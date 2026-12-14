import { copyFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const source = new URL('../src/solver_py/', import.meta.url)
const target = new URL('../dist/solver_py/', import.meta.url)
await mkdir(target, { recursive: true })
for (const name of ['department_solver.py', 'cp_solver.py', 'diagnostics.py']) {
  await copyFile(fileURLToPath(new URL(name, source)), fileURLToPath(new URL(name, target)))
}
