export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const ORCID_CANONICAL_REGEX = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/

/**
 * Strips an orcid.org URL prefix and normalizes 16-character ORCID strings
 * (e.g. "0000000218250097" or "https://orcid.org/0000-0002-1825-0097")
 * into canonical "0000-0002-1825-0097" form.
 */
export function normalizeOrcid(value) {
  if (value === undefined || value === null) return ''
  const trimmed = String(value).trim()
  if (!trimmed) return ''

  const withoutUrl = trimmed
    .replace(/^https?:\/\/(?:www\.)?orcid\.org\//i, '')
    .replace(/\s+/g, '')
  const digits = withoutUrl.replace(/-/g, '').toUpperCase()

  if (/^\d{15}[\dX]$/.test(digits)) {
    return digits.replace(/(\d{4})(\d{4})(\d{4})(\d{3}[\dX])/, '$1-$2-$3-$4')
  }
  return withoutUrl
}

export function isValidOrcid(value) {
  const normalized = normalizeOrcid(value)
  return Boolean(normalized && ORCID_CANONICAL_REGEX.test(normalized))
}

export function isValidEmail(value) {
  return EMAIL_REGEX.test(String(value || '').trim())
}
