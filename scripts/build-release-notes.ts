#!/usr/bin/env bun
/**
 * Builds an inline, OSS-grade GitHub Release body directly from per-package
 * CHANGELOG.md files (never referencing external changelogs or relying on
 * empty `--generate-notes`).
 *
 * Usage:
 *   bun scripts/build-release-notes.ts [--only pkg1,pkg2] [--out release-notes.md]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface PackageInfo {
  dir: string
  name: string
  version: string
  description: string
  stability: 'Beta' | 'Experimental'
  changelogSection: string
}

const EXPERIMENTAL_PACKAGES = new Set([
  'nitro-ui-webrtc-e2ee',
  'nitro-ui-webrtc-noise-suppression',
  'nitro-ui-webrtc-processors',
  'nitro-ui-webrtc-screen',
  'nitro-ui-webrtc-web-compat',
])

const TOPOLOGICAL_ORDER = [
  'nitro-ui-webrtc',
  'nitro-ui-webrtc-view',
  'nitro-ui-webrtc-web-compat',
  'nitro-ui-webrtc-processors',
  'nitro-ui-webrtc-screen',
  'nitro-ui-webrtc-e2ee',
  'nitro-ui-webrtc-noise-suppression',
]

function extractVersionSection(markdown: string, version: string): string {
  const lines = markdown.split(/\r?\n/)
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headingRegex = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s|\\(|$)`)

  let start = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (start === -1) {
      if (headingRegex.test(line)) {
        start = i + 1
      }
    } else if (/^##\s+/.test(line)) {
      end = i
      break
    }
  }

  if (start === -1) {
    return ''
  }

  return lines.slice(start, end).join('\n').trim()
}

function readEngineSummary(root: string): { nitroCore: string; nitroUI: string; chromium: string } {
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    workspaces?: { catalog?: Record<string, string> }
  }
  const catalog = rootPkg.workspaces?.catalog ?? {}
  const nitroCore = catalog['nitro-core'] ?? 'unknown'
  const nitroUI = catalog['nitro-ui-cli'] ?? 'unknown'

  let chromium = 'Chromium WebRTC'
  const swiftPkgPath = join(root, 'packages/nitro-ui-webrtc/Package.swift')
  if (existsSync(swiftPkgPath)) {
    const content = readFileSync(swiftPkgPath, 'utf8')
    const match =
      content.match(/exact:\s*"(\d+\.\d+\.\d+)"/) ??
      content.match(/"(\d+\.\d+\.\d+)"\.\.<"(\d+\.\d+\.\d+)"/)
    if (match?.[1]) {
      chromium = `Chromium M${match[1].split('.')[0]} (\`${match[1]}\`)`
    }
  }

  return { nitroCore, nitroUI, chromium }
}

function main() {
  const args = process.argv.slice(2)
  let onlyFilter: Set<string> | null = null
  let outFile: string | null = null

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--only' && args[i + 1]) {
      onlyFilter = new Set(args[i + 1]!.split(',').map((s) => s.trim()).filter(Boolean))
      i++
    } else if (arg === '--out' && args[i + 1]) {
      outFile = args[i + 1]!
      i++
    }
  }

  const root = process.cwd()
  const packagesDir = join(root, 'packages')
  const entries = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  const orderedDirs = [
    ...TOPOLOGICAL_ORDER.filter((name) => entries.includes(name)),
    ...entries.filter((name) => !TOPOLOGICAL_ORDER.includes(name)).sort(),
  ]

  const packages: PackageInfo[] = []
  for (const dirName of orderedDirs) {
    const dir = join(packagesDir, dirName)
    const pkgJsonPath = join(dir, 'package.json')
    if (!existsSync(pkgJsonPath)) continue

    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      name: string
      version: string
      description?: string
      private?: boolean
    }
    if (pkg.private) continue
    if (onlyFilter && !onlyFilter.has(pkg.name)) continue

    const changelogPath = join(dir, 'CHANGELOG.md')
    const changelogRaw = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : ''
    const section = extractVersionSection(changelogRaw, pkg.version)

    packages.push({
      dir: dirName,
      name: pkg.name,
      version: pkg.version,
      description: pkg.description ?? '',
      stability: EXPERIMENTAL_PACKAGES.has(pkg.name) ? 'Experimental' : 'Beta',
      changelogSection: section,
    })
  }

  const env = readEngineSummary(root)
  const out: string[] = []

  out.push('## Packages')
  out.push('')
  out.push('| Package | Version | Stability | npm |')
  out.push('| --- | --- | --- | --- |')
  for (const pkg of packages) {
    const anchor = `${pkg.name}@${pkg.version}`
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, '')
      .replace(/\s+/g, '-')
    out.push(
      `| [\`${pkg.name}\`](#${anchor}) | \`${pkg.version}\` | ${pkg.stability} | [npm](https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}) |`
    )
  }

  out.push('')
  out.push('## Compatibility')
  out.push('')
  out.push(`- **Chromium Engine:** ${env.chromium}`)
  out.push(`- **NitroUI:** \`${env.nitroUI}\``)
  out.push(`- **\`nitro-core\`:** \`${env.nitroCore}\` (resolved via \`peerDependencies\`)`)
  out.push('')
  out.push('---')
  out.push('')
  out.push('## Changelogs')
  out.push('')

  for (const pkg of packages) {
    out.push(`### ${pkg.name}@${pkg.version}`)
    out.push('')
    if (pkg.changelogSection) {
      // Demote ### inside package changelog to #### so hierarchy stays clean
      const demoted = pkg.changelogSection.replace(/^###\s+/gm, '#### ')
      out.push(demoted)
    } else {
      out.push('_No recorded user-facing changes in this release._')
    }
    out.push('')
  }

  const markdown = `${out.join('\n').trim()}\n`
  if (outFile) {
    writeFileSync(outFile, markdown, 'utf8')
  } else {
    process.stdout.write(markdown)
  }
}

main()
