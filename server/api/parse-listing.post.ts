import { createClient } from '@supabase/supabase-js'

interface ListingParseResult {
  title: string
  address: string
  postal_code: string
  city: string
  surface: number | null
  rooms: number | null
  price: number | null
  charges: number | null
  deposit: number | null
  kind: string
  contact_name: string
  contact_phone: string
  contact_email: string
  description: string
  confidence: Record<string, number>
  warnings: string[]
}

type Field = Exclude<keyof ListingParseResult, 'confidence' | 'warnings'>

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
}

function normalizeText(value: string): string {
  return decodeEntities(value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n'))
    .trim()
}

function toNumber(raw: string | null | undefined): number | null {
  if (!raw) return null
  const cleaned = decodeEntities(raw).replace(/[\s ]/g, '').replace(/[€$]/g, '')
  if (!cleaned) return null

  const commas = (cleaned.match(/,/g) ?? []).length
  const dots = (cleaned.match(/\./g) ?? []).length
  let normalized = cleaned

  if (commas && dots) normalized = cleaned.replace(/\./g, '').replace(',', '.')
  else if (commas === 1 && /,\d{1,2}$/.test(cleaned)) normalized = cleaned.replace(',', '.')
  else if (dots === 1 && /\.\d{3}$/.test(cleaned) && cleaned.length > 4) normalized = cleaned.replace('.', '')
  else normalized = cleaned.replace(/,/g, '')

  const value = Number(normalized)
  return Number.isFinite(value) ? value : null
}

function amountFrom(match: RegExpMatchArray | null, max: number): number | null {
  const value = toNumber(match?.[1])
  return value !== null && value > 0 && value <= max ? value : null
}

function extractAmountAfter(source: string, labels: string[], max: number): number | null {
  for (const label of labels) {
    const pattern = new RegExp(`${escapeRegex(label)}[^0-9]{0,40}([0-9][0-9\\s.,]*)\\s*(?:€|euros?)?`, 'i')
    const value = amountFrom(source.match(pattern), max)
    if (value !== null) return value
  }
  return null
}

function extractCharges(source: string): number | null {
  const patterns = [
    /\bcharges?\s+prévisionnelles?[^0-9]{0,40}([0-9][0-9\s.,]*)\s*(?:€|euros?)?/i,
    /\bprovisions?\s+(?:de\s+)?charges?\b[^0-9]{0,40}([0-9][0-9\s.,]*)\s*(?:€|euros?)?/i,
    /\bcharges?[^0-9\n]{0,120}?(?:sont\s+de|s'élèvent\s+à)\s*([0-9][0-9\s.,]*)\s*(?:€|euros?)/i,
    /\bcharges?\s*(?!comprises?|comprenant|incluses?|compris|inclus)[^0-9]{0,25}([0-9][0-9\s.,]*)\s*(?:€|euros?)?/i
  ]

  for (const pattern of patterns) {
    const value = amountFrom(source.match(pattern), 5000)
    if (value !== null) return value
  }
  return null
}

function extractPrice(source: string): number | null {
  const included = source.match(/\b([0-9][0-9\s.,]*)\s*€\s*(?:[0-9][0-9\s.,]*\s*€\s*)?\/\s*mois[^0-9]{0,60}charges comprises/i)
  const includedValue = amountFrom(included, 20000)
  if (includedValue !== null) return includedValue

  const labeled = extractAmountAfter(source, [
    'loyer (charges comprises)',
    'loyer charges comprises',
    'loyer mensuel',
    'prix de vente',
    'prix affiché',
    'prix',
    'loyer'
  ], 20000)
  if (labeled !== null) return labeled

  return amountFrom(source.match(/\b([0-9][0-9\s.,]*)\s*€\s*(?:\/\s*mois|par\s+mois)\b/i), 20000)
}

function cleanCity(raw: string): string {
  const splitCamel = raw.replace(/([a-zà-ÿ])([A-ZÀ-Ö])/g, '$1 $2')
  return splitCamel.split(/\s+/).filter(Boolean).pop() ?? raw
}

function extractPostalAndCity(source: string): { postal_code: string, city: string } {
  const locationSource = source.split(/\b(?:RCS|RCP|SIRET|SIREN|N° Carte pro|délivrée par la CCI|Mandataire indépendant|Transaction\s*:)/i)[0] ?? source

  const iconMatch = locationSource.match(/\baddress-icon\s+([A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}){0,2})\s*\(?\s*(\d{5})\s*\)?/i)
  if (iconMatch) return { city: cleanCity(iconMatch[1] ?? ''), postal_code: iconMatch[2] ?? '' }

  const cityFirst = locationSource.match(/\b([A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}){0,2})\s*\(?\s*(\d{5})\s*\)?\b/)
  if (cityFirst) return { city: cleanCity(cityFirst[1] ?? ''), postal_code: cityFirst[2] ?? '' }

  const postalFirst = locationSource.match(/\b(\d{5})\s*\)?\s+([A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}){0,2})/)
  if (postalFirst) return { postal_code: postalFirst[1] ?? '', city: cleanCity(postalFirst[2] ?? '') }

  const descriptionCity = locationSource.match(/\b(?:à|a)\s+([A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,})(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]{2,}){0,2}\b/i)
  if (descriptionCity) return { city: cleanCity(descriptionCity[1] ?? ''), postal_code: '' }

  return { postal_code: '', city: '' }
}

function extractSurface(source: string): { value: number | null, score: number } {
  const labeled = source.match(/\b(?:surface|superficie)(?:\s+habitable)?[^0-9]{0,25}([0-9]+(?:[.,][0-9]+)?)\s*m(?:²|2)?/i)
  const labeledValue = amountFrom(labeled, 2000)
  if (labeledValue !== null) return { value: labeledValue, score: 0.7 }

  const generic = source.match(/\b([0-9]+(?:[.,][0-9]+)?)\s*m(?:²|2)(?!\w)/i)
  return { value: amountFrom(generic, 2000), score: 0.4 }
}

function extractRooms(source: string): number | null {
  const patterns = [
    /\b(?:nombre\s+de\s+)?pièces?\s*:?\s*([1-9]\d*)\b/i,
    /\b([1-9]\d*)\s*pièces?\b/i,
    /\b[Ff]\s*([1-9]\d*)\b/
  ]

  for (const pattern of patterns) {
    const value = amountFrom(source.match(pattern), 20)
    if (value !== null) return value
  }
  return null
}

function contentLines(source: string): string[] {
  return source.split('\n').map((line) => line.trim()).filter(Boolean)
}

function isGenericListingLine(line: string): boolean {
  return /^(appartement\s+à\s+(louer|vendre)|location|vente|vends|aller au contenu|accueil|immobilier|locations?|mes recherches|favoris|messages|réservez)/i.test(line)
}

function isTitleLine(line: string): boolean {
  return line.length >= 10
    && line.length <= 140
    && /^(grand|beau|belle|superbe|charmant|spacieux|appartement|maison|studio|loft|villa)/i.test(line)
    && !isGenericListingLine(line)
}

function extractDescription(source: string): string {
  const match = source.match(/\bdescription\s*:?\s*([\s\S]{0,1600})/i)
  if (!match) {
    const lines = contentLines(source)
    const start = lines.findIndex(isTitleLine)
    if (start >= 0) {
      let value = lines.slice(start).join(' ')
      const stop = value.search(/\bcaractéristiques\b/i)
      if (stop >= 0) value = value.slice(0, stop)
      return value.replace(/\s+/g, ' ').trim().slice(0, 1200)
    }
    return source.replace(/\s+/g, ' ').trim().slice(0, 1200)
  }

  let value = match[1] ?? ''
  const stop = value.search(/\b(?:les informations clés|détail du prix|proposé par|contacter|signaler|photos?\s*\()/i)
  if (stop >= 0) value = value.slice(0, stop)
  return value.replace(/\s+/g, ' ').trim().slice(0, 1200)
}

function extractTitle(source: string, description: string, kind: string, rooms: number | null, surface: number | null, city: string): string {
  const lines = contentLines(source)
  const titleLine = lines.find(isTitleLine) ?? ''
  const fallbackLine = lines.find((line) => line.length > 5 && !isGenericListingLine(line)) ?? ''

  let title = (titleLine || description || fallbackLine).split(/[.\n]/)[0]?.trim() ?? ''
  title = title
    .replace(/^(?:appartement|location|vente|vends|à louer|à vendre)\s+/i, '')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 120)

  if (title.length < 5) {
    const parts = [
      kind === 'location' ? 'Location' : kind === 'achat' ? 'Vente' : '',
      rooms ? `${rooms} pièces` : '',
      surface ? `${surface} m²` : '',
      city
    ].filter(Boolean)
    title = parts.join(' · ')
  }

  return title
}

function createResult(): ListingParseResult {
  return {
    title: '',
    address: '',
    postal_code: '',
    city: '',
    surface: null,
    rooms: null,
    price: null,
    charges: null,
    deposit: null,
    kind: '',
    contact_name: '',
    contact_phone: '',
    contact_email: '',
    description: '',
    confidence: {},
    warnings: []
  }
}

function set<K extends Field>(result: ListingParseResult, key: K, value: ListingParseResult[K], score: number): void {
  if (value === '' || value === null || value === undefined) return
  const current = result[key]
  const currentScore = result.confidence[key] ?? 0
  const empty = current === '' || current === null || current === undefined
  if (empty || score > currentScore) {
    (result as unknown as Record<string, unknown>)[key] = value
    result.confidence[key] = score
  }
}

function parseListing(raw: string): ListingParseResult {
  const result = createResult()
  const text = normalizeText(raw)
  const lower = text.toLowerCase()

  if (/(à vendre|à la vente|vente|achat|vends|immobilier neuf)/.test(lower)) set(result, 'kind', 'achat', 0.6)
  else if (/(à louer|location|louer)/.test(lower)) set(result, 'kind', 'location', 0.6)

  const location = extractPostalAndCity(text)
  set(result, 'postal_code', location.postal_code, 0.7)
  set(result, 'city', location.city, 0.7)

  const surface = extractSurface(text)
  set(result, 'surface', surface.value, surface.score)

  const rooms = extractRooms(text)
  set(result, 'rooms', rooms, 0.7)

  set(result, 'price', extractPrice(text), 0.7)

  set(result, 'charges', extractCharges(text), 0.65)
  set(result, 'deposit', extractAmountAfter(text, ['dépôt de garantie', 'depot de garantie', 'caution'], 20000), 0.7)

  const address = text.match(/(?:adresse|lieu)[^:\n]{0,20}:\s*([^,;\n]{5,120})/i)
  set(result, 'address', address?.[1]?.trim() ?? '', 0.6)
  if (!result.address && result.city) set(result, 'address', `${result.city}${result.postal_code ? ` ${result.postal_code}` : ''}`, 0.35)

  set(result, 'contact_phone', text.match(/(?:(?:\+33[\s.-]?)|0)[1-9](?:[\s.-]?\d{2}){4}/)?.[0] ?? '', 0.6)
  set(result, 'contact_email', text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? '', 0.6)
  set(result, 'contact_name', text.match(/(?:agence|contact|cabinet)[^:\n]{0,20}:\s*([^,\n]{2,60})/i)?.[1]?.trim() ?? '', 0.6)
  set(result, 'contact_name', text.match(/\b([A-Z][A-Za-zÀ-ÖØ-öø-ÿ'’-]+(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'’-]+){1,2})\s*\n?\s*(?:Mandataire|Agent|Agence|Contact)\b/i)?.[1]?.trim() ?? '', 0.55)

  const description = extractDescription(text)
  set(result, 'description', description, 0.7)
  set(result, 'title', extractTitle(text, description, result.kind, result.rooms, result.surface, result.city), 0.6)

  const missing = ([
    ['title', 'titre'],
    ['price', 'prix'],
    ['surface', 'surface'],
    ['city', 'ville'],
    ['contact_phone', 'téléphone']
  ] as const).filter(([key]) => result[key] === '' || result[key] === null).map(([, label]) => label)

  if (missing.length) result.warnings.push(`Non trouvé : ${missing.join(', ')}.`)
  return result
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Connexion requise.' })

  if (!config.public.supabaseUrl || !config.public.supabasePublishableKey) {
    throw createError({ statusCode: 500, statusMessage: 'Supabase n’est pas configuré.' })
  }

  const supabase = createClient(config.public.supabaseUrl, config.public.supabasePublishableKey, { auth: { persistSession: false } })
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) throw createError({ statusCode: 401, statusMessage: 'Session invalide.' })

  const body = await readBody<{ text?: string }>(event)
  const text = body?.text?.trim()
  if (!text) throw createError({ statusCode: 400, statusMessage: 'Texte de l’annonce manquant.' })
  if (text.length > 20_000) throw createError({ statusCode: 413, statusMessage: 'Le texte est trop long.' })

  return parseListing(text)
})
