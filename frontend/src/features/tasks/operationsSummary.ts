import { createContext } from 'react'
import type { OperationsSummary } from './api'

export const OperationsSummaryContext = createContext<
  ((summary: OperationsSummary | null) => void) | null
>(null)
