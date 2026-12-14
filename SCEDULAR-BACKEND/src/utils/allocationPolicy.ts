export interface AllocationBand {
  id: string
  name: string
  minExperience: number
  maxExperience: number | null // null means infinity (e.g. 13+)
  eligibleYears: string[] // ['Year 1', 'Year 2']
  maxTotalPreferences: number
  maxPreferencesPerYear: number
}

export interface AllocationConfig {
  seniorThreshold: number // default 13
  bands: AllocationBand[] // custom bands, used when dynamicBandsEnabled is false
  /** HOD-controlled: derive bands statistically from the configured allocation experiences. Default true. */
  dynamicBandsEnabled?: boolean
  subjectMinExperienceRules?: Record<string, number> // subjectId -> minExperience required
  // HOD-controlled toggle: whether SCEDULAR AI is available to FACULTY users.
  // The motivational quote card is unaffected by this -- it always shows.
  facultyAiEnabled?: boolean // default true when unset
  /** HOD-controlled: may a teacher open other teachers' timetables and download class / lab sheets? Default true when unset. */
  facultyCanSeeOtherTimetables?: boolean
  /** Planning figure: a teacher takes about this many sections of one subject (decides how many preferences a subject accepts). Default 3. */
  avgSectionsPerTeacher?: number
  /** Most periods a teacher is allocated per week (also the basis of "need more teachers"). Default 28. */
  maxWeeklyPeriods?: number
  /** HOD-controlled toggle: whether faculty can open and submit subject preferences. Default true when unset. */
  preferencesOpen?: boolean
  /** HOD-controlled toggle: allow teachers to submit preference even when all slots for a subject are filled. Default false. */
  allowOverSubscription?: boolean
}

export const DEFAULT_ALLOCATION_CONFIG: AllocationConfig = {
  seniorThreshold: 13,
  dynamicBandsEnabled: true,
  bands: [
    {
      id: 'band-1',
      name: '0–9 Years (Junior)',
      minExperience: 0,
      maxExperience: 9,
      eligibleYears: ['Year 1', 'Year 2'],
      maxTotalPreferences: 1,
      maxPreferencesPerYear: 1,
    },
    {
      id: 'band-2',
      name: '10–13 Years (Mid-Level)',
      minExperience: 10,
      maxExperience: 13, // 10 to <13
      eligibleYears: ['Year 2', 'Year 3', 'Year 4'],
      maxTotalPreferences: 2,
      maxPreferencesPerYear: 1,
    },
    {
      id: 'band-3',
      name: '13+ Years (Senior)',
      minExperience: 13,
      maxExperience: null,
      eligibleYears: ['Year 3', 'Year 4'],
      maxTotalPreferences: 2,
      maxPreferencesPerYear: 2,
    },
  ],
  subjectMinExperienceRules: {},
  avgSectionsPerTeacher: 3,
  maxWeeklyPeriods: 22,
  preferencesOpen: true,
  allowOverSubscription: false,
}

export interface PolicyEvaluation {
  allocationExperience: number | null
  band: AllocationBand
  eligibleYears: string[]
  lockedYears: string[]
  maxTotalPreferences: number
  maxPreferencesPerYear: number
  reasons: Record<string, string> // Year/Subject -> Lock reason
}

export function computeStatisticalDynamicBands(allExperiences: number[]): AllocationBand[] {
  const valid = allExperiences.filter(e => typeof e === 'number' && !isNaN(e) && e >= 0)
  if (valid.length < 3) {
    return DEFAULT_ALLOCATION_CONFIG.bands
  }

  const n = valid.length
  const mean = valid.reduce((acc, v) => acc + v, 0) / n
  const variance = valid.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n
  const stdDev = Math.sqrt(variance)

  // Normal distribution split: mu - 0.43*sigma (~33rd percentile), mu + 0.43*sigma (~67th percentile)
  let lowerThreshold = Math.max(1, Math.round(mean - 0.43 * stdDev))
  let upperThreshold = Math.max(lowerThreshold + 1, Math.round(mean + 0.43 * stdDev))

  // Fallback to percentiles if variance is extremely low or thresholds collapse
  if (stdDev < 0.5 || lowerThreshold === upperThreshold) {
    const sorted = [...valid].sort((a, b) => a - b)
    const p33 = sorted[Math.floor(n * 0.33)]
    const p67 = sorted[Math.floor(n * 0.67)]
    lowerThreshold = Math.max(1, Math.round(p33))
    upperThreshold = Math.max(lowerThreshold + 1, Math.round(p67))
  }

  return [
    {
      id: 'dynamic-band-junior',
      name: `0–${lowerThreshold} Yrs (Junior · < μ - 0.4σ)`,
      minExperience: 0,
      maxExperience: lowerThreshold,
      eligibleYears: ['Year 1', 'Year 2'],
      maxTotalPreferences: 1,
      maxPreferencesPerYear: 1,
    },
    {
      id: 'dynamic-band-mid',
      name: `${lowerThreshold}–${upperThreshold} Yrs (Mid-Level · μ ± 0.4σ)`,
      minExperience: lowerThreshold,
      maxExperience: upperThreshold,
      eligibleYears: ['Year 2', 'Year 3'],
      maxTotalPreferences: 2,
      maxPreferencesPerYear: 1,
    },
    {
      id: 'dynamic-band-senior',
      name: `${upperThreshold}+ Yrs (Senior · ≥ μ + 0.4σ)`,
      minExperience: upperThreshold,
      maxExperience: null,
      eligibleYears: ['Year 3', 'Year 4'],
      maxTotalPreferences: 2,
      maxPreferencesPerYear: 2,
    },
  ]
}

/** The band set the engine will actually use for this configuration and roster. */
export function effectiveAllocationBands(
  config: AllocationConfig,
  facultyExperiences?: number[]
): AllocationBand[] {
  const enabled = config.dynamicBandsEnabled !== false
  if (enabled && facultyExperiences && facultyExperiences.length >= 3) {
    return computeStatisticalDynamicBands(facultyExperiences)
  }
  return config.bands
}

export function getAllocationPolicy(
  allocationExperience: number | null | undefined,
  config: AllocationConfig = DEFAULT_ALLOCATION_CONFIG,
  facultyExperiences?: number[]
): PolicyEvaluation {
  const allYears = ['Year 1', 'Year 2', 'Year 3', 'Year 4']
  const bands = effectiveAllocationBands(config, facultyExperiences)

  if (allocationExperience == null || allocationExperience === undefined || isNaN(Number(allocationExperience))) {
    const unconfiguredBand: AllocationBand = {
      id: 'unconfigured',
      name: 'Experience Not Configured',
      minExperience: 0,
      maxExperience: null,
      eligibleYears: [],
      maxTotalPreferences: 0,
      maxPreferencesPerYear: 0,
    }
    const reasons: Record<string, string> = {}
    for (const year of allYears) {
      reasons[year] = 'Allocation experience not configured. Please configure your allocation experience before selecting subjects.'
    }
    return {
      allocationExperience: null,
      band: unconfiguredBand,
      eligibleYears: [],
      lockedYears: allYears,
      maxTotalPreferences: 0,
      maxPreferencesPerYear: 0,
      reasons,
    }
  }

  const exp = Math.max(0, Number(allocationExperience))

  // Find matching band
  let matchedBand = bands.find(b => {
    if (b.maxExperience === null) {
      return exp >= b.minExperience
    }
    return exp >= b.minExperience && exp < b.maxExperience
  })

  // Fallback if none matched
  if (!matchedBand) {
    if (exp >= config.seniorThreshold) {
      matchedBand = bands[bands.length - 1]
    } else {
      matchedBand = bands[0]
    }
  }

  const eligibleYears = matchedBand.eligibleYears
  const lockedYears = allYears.filter(y => !eligibleYears.includes(y))
  const reasons: Record<string, string> = {}

  for (const year of lockedYears) {
    reasons[year] = `Not available for your current allocation experience (${exp} years). Dynamic band: ${matchedBand.name}`
  }

  return {
    allocationExperience: exp,
    band: matchedBand,
    eligibleYears,
    lockedYears,
    maxTotalPreferences: matchedBand.maxTotalPreferences,
    maxPreferencesPerYear: matchedBand.maxPreferencesPerYear,
    reasons,
  }
}
