import fs from 'node:fs'

import {describe, expect, it} from 'vitest'

describe('release signature verification contract', () => {
  it('requires online revocation, timestamp validity, and embedded certificate identity', () => {
    const workflow = fs.readFileSync('.github/workflows/release.yml', 'utf8')
    const verifier = fs.readFileSync('scripts/release/verify-zxp-signature.ps1', 'utf8')

    expect(workflow).toContain('-verify $zxp -certInfo')
    expect(workflow).not.toContain('-skipOnlineRevocationChecks')
    expect(workflow).toContain('verify-zxp-signature.ps1')
    expect(workflow).toContain('verify-signing-certificate.ps1')
    expect(workflow).not.toContain('.Import(')
    expect(verifier).toContain('Revoked:\\s*false')
    expect(verifier).toContain('Valid and within certificate validity dates at time of signing')
    expect(verifier).toContain("META-INF/signatures.xml")
    expect(verifier).toContain("local-name()='X509Certificate'")
    expect(verifier).toContain('GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)')
    expect(verifier).toContain('CheckSignature($matchingCertificates[0], $true)')
    expect(verifier).toContain("@('C=KR', 'CN=taeyoon0137-bodygroovn', 'O=taeyoon0137', 'S=Seoul')")
  })

  it('normalizes empty PowerShell comparisons under StrictMode', () => {
    const signingVerifier = fs.readFileSync('scripts/release/verify-signing-certificate.ps1', 'utf8')
    const packageVerifier = fs.readFileSync('scripts/release/verify-zxp-signature.ps1', 'utf8')

    expect(signingVerifier).toContain('@(Compare-Object $actualSubjectParts $expectedSubjectParts).Count')
    expect(packageVerifier).toContain('@(Compare-Object $actualSubjectParts $expectedSubjectParts).Count')
  })

  it('keeps the signing job away from repository dependencies and pull requests', () => {
    const release = fs.readFileSync('.github/workflows/release.yml', 'utf8')
    const jobs = release.split(/^ {2}(?=[a-z]+:$)/m)
    const sign = jobs.find((job) => job.startsWith('sign:'))
    const others = [
      ...jobs.filter((job) => job !== sign),
      ...['check', 'policy', 'version'].map((name) => fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8')),
    ].join('')

    expect(sign).toContain('environment: release-signing')
    expect(sign).toContain('sparse-checkout: scripts/release/*.ps1')
    expect(sign).not.toMatch(/mise|yarn|\bnode\b/)
    expect(others).not.toContain('secrets.')
    expect(others).not.toContain('environment:')
    expect(others).not.toContain('pull_request_target')
    expect(release).toContain("if: github.ref == 'refs/heads/develop'")
  })

  it('installs the exact toolchain through pinned mise inputs', () => {
    const workflows = ['check', 'policy', 'release', 'version']
      .map((name) => fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8'))
      .join('')
    const lock = fs.readFileSync('mise.lock', 'utf8')
    const config = fs.readFileSync('mise.toml', 'utf8')
    const mise = [...workflows.matchAll(/uses: jdx\/mise-action@\S+.*\n\s+with:\n\s+version: (.*)/g)]

    expect(mise.map(([, version]) => version)).toEqual(['2026.8.14', '2026.8.14'])
    expect(workflows.match(/jdx\/mise-action/g)).toHaveLength(mise.length)
    expect(workflows).not.toMatch(/actions\/setup-node|corepack|^\s+yarn\s/im)
    for (const [, action] of workflows.matchAll(/^[ -]+uses: ((?!taeyoon0137\/|\.\/).*)/gm)) {
      expect(action).toMatch(/@[0-9a-f]{40} # v\d/)
    }
    for (const platform of ['linux-x64', 'macos-x64', 'macos-arm64', 'windows-x64']) {
      expect(config).toContain(`"${platform}"`)
      expect(lock).toContain(`platforms.${platform}`)
    }
  })

  it('preserves byte-exact build inputs across platform checkouts', () => {
    const attributes = fs.readFileSync('.gitattributes', 'utf8')

    expect(attributes).toContain('* text=auto eol=lf')
    expect(attributes).toContain('.yarn/plugins/@echoscript-yarn-plugin.cjs text eol=lf')
    expect(attributes).toContain('lib/CSInterface/CSInterface.js text eol=lf')
    expect(attributes).toContain('player/lottie.js text eol=lf')
    expect(attributes).toContain('player/lottie.min.js text eol=lf')
  })
})
