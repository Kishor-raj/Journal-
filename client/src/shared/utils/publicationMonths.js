export const PUBLICATION_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function getCurrentMonthName(date = new Date()) {
  return PUBLICATION_MONTHS[date.getMonth()]
}

export function formatPublishedMonthRange(fromMonth, toMonth) {
  const from = typeof fromMonth === 'string' ? fromMonth.trim() : ''
  const to = typeof toMonth === 'string' ? toMonth.trim() : ''
  if (from && to) {
    return from === to ? from : `${from}-${to}`
  }
  return from || to || ''
}

export function resolveVolumeMonthRange(articles = []) {
  const ranges = []
  for (const art of articles) {
    const from = typeof art?.publishedMonthFrom === 'string' ? art.publishedMonthFrom.trim() : ''
    const to = typeof art?.publishedMonthTo === 'string' ? art.publishedMonthTo.trim() : ''
    if (from || to) {
      ranges.push({ from: from || to, to: to || from })
    }
  }
  if (ranges.length === 0) return ''

  const firstKey = `${ranges[0].from}::${ranges[0].to}`
  if (ranges.every((r) => `${r.from}::${r.to}` === firstKey)) {
    return formatPublishedMonthRange(ranges[0].from, ranges[0].to)
  }

  let minFromIdx = Infinity
  let maxToIdx = -1
  let validIndices = true
  for (const r of ranges) {
    const fIdx = PUBLICATION_MONTHS.indexOf(r.from)
    const tIdx = PUBLICATION_MONTHS.indexOf(r.to)
    if (fIdx === -1 || tIdx === -1 || fIdx > tIdx) {
      validIndices = false
      break
    }
    if (fIdx < minFromIdx) minFromIdx = fIdx
    if (tIdx > maxToIdx) maxToIdx = tIdx
  }

  if (validIndices && minFromIdx <= maxToIdx) {
    return formatPublishedMonthRange(PUBLICATION_MONTHS[minFromIdx], PUBLICATION_MONTHS[maxToIdx])
  }

  return formatPublishedMonthRange(ranges[0].from, ranges[0].to)
}
