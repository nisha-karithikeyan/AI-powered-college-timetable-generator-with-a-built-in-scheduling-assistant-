import { useEffect, useRef, useState } from 'react'
import { FileDown } from 'lucide-react'
import { api, downloadFile, type WorkloadStatus } from '../api'
import { notifyError } from '../notify'

/** Live status of the faculty workload PDF; re-read whenever `refreshKey` changes (e.g. after an assignment). */
export function useWorkloadStatus(refreshKey?: unknown, enabled = true, onError?: (e: unknown) => void): WorkloadStatus | null {
  const [st, setSt] = useState<WorkloadStatus | null>(null)
  const report = useRef(onError)
  report.current = onError
  useEffect(() => {
    if (!enabled) return
    api.facultyAllocation.workloadStatus()
      .then(setSt)
      .catch(e => { setSt(null); report.current?.(e) })
  }, [refreshKey, enabled])
  return st
}

/** Tooltip: which semesters the PDF covers. */
export function workloadHint(st: WorkloadStatus | null): string {
  if (!st) return 'Faculty workload covering all semesters at once.'
  return `Includes all semesters (${st.included.join(', ')}) at once in one document.`
}

export const downloadWorkload = () => downloadFile('/hod/workload/export', 'Faculty-Workload.pdf')
export const downloadWorkloadExcel = () => downloadFile('/hod/workload/export.xlsx', 'Faculty-Workload.xlsx')

/** "Download workload (PDF)" button for the HOD: enabled once at least one semester of the cycle is fully assigned. */
export default function WorkloadDownloadButton({ refreshKey, onError }: { refreshKey?: unknown; onError?: (msg: string) => void }) {
  const st = useWorkloadStatus(refreshKey, true, e => notifyError(e, { key: 'workload-status', message: 'We could not check whether the workload PDF is ready.' }))
  const [busy, setBusy] = useState(false)
  const ready = !!st?.ready
  const go = async () => {
    setBusy(true)
    try {
      await downloadWorkload()
    } catch (e) {
      notifyError(e, { key: 'workload-download', message: 'We could not prepare the workload PDF. Please try again.' })
      onError?.(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }
  return (
    <button onClick={go} disabled={!ready || busy} title={workloadHint(st)}
      className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[0.9286rem] font-500 text-[color:var(--c-700)] bg-white/15 backdrop-blur ring-1 ring-[color:var(--c-700)]/25 hover:bg-white/30 transition disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-white/15">
      <FileDown size={14} /> {busy ? 'Preparing…' : 'Download workload (PDF)'}
    </button>
  )
}
