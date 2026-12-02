const currency = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
})

export const formatTokens = new Intl.NumberFormat().format

export function formatEstimatedCost(value: string) {
  const amount = Number(value)
  return amount > 0 && amount < 0.000001
    ? '<' + currency.format(0.000001)
    : currency.format(amount)
}

export function formatElapsed(ms: number) {
  if (ms < 1000) return `${ms} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.floor(ms / 1000)
  return `${Math.floor(seconds / 60)} m ${seconds % 60} s`
}
