import type { CrisisRequest, SkuEquivalent } from '../../contract/types.ts'

export const crisisStore = new Map<string, CrisisRequest>()
export const approvedEquivalentsStore: SkuEquivalent[] = []
