import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Keep the development checkout linked under @local in existing DSH profiles.
const source = resolve(process.argv[2] || '.')
const output = resolve(process.argv[3] || 'dist')
const stage = mkdtempSync(join(tmpdir(), 'dsh-pack-'))
const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
if (process.env.RELEASE_TAG) assert.equal(process.env.RELEASE_TAG, `v${pkg.version}`)
const local = '@local/dsh-reasoning-effort-autodetect'
assert.equal(pkg.name, local)
pkg.name = '@jimmypury/dsh-reasoning-effort-autodetect'
delete pkg.private
delete pkg.scripts
const patch = readFileSync(join(source, 'cordis.patch.yml'), 'utf8')
assert.equal(patch.split(local).length, 2)
writeFileSync(join(stage, 'cordis.patch.yml'), patch.replace(local, pkg.name))
writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
const files = ['index.js', 'resolve.js', 'detect.js', 'knowledge.json', 'LICENSE',
  'LICENSE.better-reasoning-effort', 'README.md', 'icon.svg', 'locale/en.json', 'locale/zh.json']
for (const file of files) {
  mkdirSync(dirname(join(stage, file)), { recursive: true })
  copyFileSync(join(source, file), join(stage, file))
}
mkdirSync(output, { recursive: true })
const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', output], { cwd: stage }))
assert.deepEqual(pack.files.map(f => f.path).sort(), [...files, 'package.json', 'cordis.patch.yml'].sort())
const archive = readFileSync(join(output, pack.filename))
writeFileSync(join(output, 'SHA256SUMS'), `${createHash('sha256').update(archive).digest('hex')}  ${pack.filename}\n`)
console.log(pack.name, pack.version, pack.filename)
