import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const publishScript = path.resolve('scripts/release/publish.sh')
const zxp = 'bodygroovn-v6.0.1.zxp'

// Keeps one release in $GH_STATE: its files, notes, and whether it is a draft.
const fakeGh = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$GH_STATE/log"
if [ "\${GH_FAIL:-}" = "$2" ]; then exit 1; fi
release="$GH_STATE/release"
case "$1 $2" in
  'release list') if [ -d "$release" ]; then cat "$release/draft"; fi ;;
  'release delete') rm -r "$release" ;;
  'release create')
    mkdir -p "$release/assets"
    cp "$4" "$5" "$release/assets"
    echo true > "$release/draft"
    while [ "$1" != --notes-file ]; do shift; done
    cp "$2" "$release/notes.md"
    ;;
  'release download') cp -R "$release/assets" "$5" ;;
  'release edit') echo false > "$release/draft" ;;
  *) exit 2 ;;
esac
`

let root
let work
let state

const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim()
const remoteRef = (ref) => git('ls-remote', 'origin', ref).split('\t')[0]
const release = (file) => fs.readFileSync(path.join(state, 'release', file), 'utf8')

function commit(message) {
  git('commit', '--quiet', '--allow-empty', '-m', message)
  return git('rev-parse', 'HEAD')
}

function sign(contents) {
  const digest = createHash('sha256').update(contents).digest('hex')
  fs.rmSync(path.join(root, 'signed'), { force: true, recursive: true })
  fs.mkdirSync(path.join(root, 'signed'))
  fs.writeFileSync(path.join(root, 'signed', zxp), contents)
  fs.writeFileSync(path.join(root, 'signed', `${zxp}.sha256`), `${digest}  ${zxp}\n`)
  return digest
}

function publish(env) {
  return spawnSync('bash', [publishScript, path.join(root, 'signed')], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      AFTER_EFFECTS_TESTED: 'false',
      GH_STATE: state,
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
      VERSION: '6.0.1',
      ...env,
    },
  })
}

let released
let head
let SHA256

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bodygroovn-publish-'))
  work = path.join(root, 'work')
  state = path.join(root, 'state')
  for (const directory of ['bin', 'state', 'work']) fs.mkdirSync(path.join(root, directory))
  fs.writeFileSync(path.join(root, 'bin', 'gh'), fakeGh, { mode: 0o755 })

  execFileSync('git', ['init', '--quiet', '--bare', path.join(root, 'remote.git')])
  git('init', '--quiet', '--initial-branch=develop')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@bodygroovn.invalid')
  git('remote', 'add', 'origin', path.join(root, 'remote.git'))
  fs.writeFileSync(
    path.join(work, 'CHANGELOG.md'),
    '# bodygroovn\n\n## 6.0.1\n\n### Patch Changes\n\n- Update libraries.\n\n## 6.0.0\n\n- Launch.\n',
  )
  git('add', '--all')
  released = commit('released')
  git('push', '--quiet', 'origin', 'HEAD:refs/heads/main')
  head = commit('chore: version packages')
  SHA256 = sign('signed once')
})

afterEach(() => fs.rmSync(root, { force: true, recursive: true }))

describe('release publication', () => {
  it('fast-forwards main, tags the commit and publishes exactly the signed files', () => {
    const result = publish({ SHA256 })

    expect(result.status, result.stderr).toBe(0)
    expect(remoteRef('refs/heads/main')).toBe(head)
    expect(remoteRef('refs/tags/v6.0.1')).toBe(head)
    expect(release('draft')).toBe('false\n')
    expect(fs.readdirSync(path.join(state, 'release', 'assets'))).toEqual([zxp, `${zxp}.sha256`])
  })

  it('takes the notes from the changelog and says when After Effects was not tested', () => {
    publish({ SHA256 })
    expect(release('notes.md')).toContain('- Update libraries.')
    expect(release('notes.md')).not.toContain('Launch')
    expect(release('notes.md')).toContain('Not tested in After Effects.')

    fs.rmSync(path.join(state, 'release'), { recursive: true })
    publish({ SHA256, AFTER_EFFECTS_TESTED: 'true' })
    expect(release('notes.md')).toContain('- Update libraries.')
    expect(release('notes.md')).not.toContain('Not tested')
  })

  it.each(['list', 'create', 'download'])('leaves main and tags alone when "gh release %s" fails', (command) => {
    expect(publish({ SHA256, GH_FAIL: command }).status).not.toBe(0)
    expect(remoteRef('refs/heads/main')).toBe(released)
    expect(remoteRef('refs/tags/v6.0.1')).toBe('')

    expect(publish({ SHA256 }).status).toBe(0)
    expect(release('draft')).toBe('false\n')
  })

  it('replaces the draft when a run is repeated after publication failed', () => {
    expect(publish({ SHA256, GH_FAIL: 'edit' }).status).not.toBe(0)
    expect(remoteRef('refs/tags/v6.0.1')).toBe(head)
    expect(release('draft')).toBe('true\n')

    expect(publish({ SHA256: sign('signed twice') }).status).toBe(0)
    expect(release('draft')).toBe('false\n')
    expect(release(`assets/${zxp}`)).toBe('signed twice')
  })

  it('accepts a repeated run after publication but never replaces published files', () => {
    publish({ SHA256 })
    fs.rmSync(path.join(state, 'log'))

    expect(publish({ SHA256 }).status).toBe(0)
    expect(publish({ SHA256: sign('signed twice') }).stderr).toContain('differ from the signed files')
    expect(release(`assets/${zxp}`)).toBe('signed once')
    expect(fs.readFileSync(path.join(state, 'log'), 'utf8')).not.toMatch(/release (create|delete|edit)/)
  })

  it.each([
    ['another digest', () => ({ SHA256: '0'.repeat(64) }), 'does not match the digest'],
    ['a tag on another commit', () => git('push', '--quiet', 'origin', `${released}:refs/tags/v6.0.1`), 'another commit'],
    ['a missing changelog section', () => fs.writeFileSync(path.join(work, 'CHANGELOG.md'), '## 6.0.0\n'), 'no notes'],
  ])('refuses %s before changing anything', (_name, arrange, message) => {
    const overrides = arrange()
    const result = publish({ SHA256, ...(typeof overrides === 'object' ? overrides : {}) })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(message)
    expect(remoteRef('refs/heads/main')).toBe(released)
    expect(fs.existsSync(path.join(state, 'release'))).toBe(false)
  })

  it('does not publish when main cannot be fast-forwarded', () => {
    git('checkout', '--quiet', '--detach', released)
    git('push', '--quiet', 'origin', `${commit('diverged')}:refs/heads/main`)
    git('checkout', '--quiet', 'develop')

    expect(publish({ SHA256 }).status).not.toBe(0)
    expect(remoteRef('refs/tags/v6.0.1')).toBe('')
    expect(release('draft')).toBe('true\n')
  })
})
