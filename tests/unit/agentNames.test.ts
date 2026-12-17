import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentNames } from '../../src/main/repos'

const agent = (name: string) => `---\nname: ${name}\ndescription: does ${name}\n---\nbody`

describe('agentNames', () => {
  it('lists only real agents: frontmatter name + description, top level or one folder down, symlinks followed, hidden skipped', () => {
    const t = mkdtempSync(join(tmpdir(), 'agents-'))
    const user = join(t, 'user'), team = join(t, 'teams', 'shared'), repo = join(t, 'repo')
    mkdirSync(user); mkdirSync(team, { recursive: true }); mkdirSync(join(repo, 'team-x'), { recursive: true }); mkdirSync(join(user, '.hidden'))
    writeFileSync(join(user, 'solo.md'), agent('solo'))
    writeFileSync(join(user, 'CLAUDE.md'), '# notes, no frontmatter')
    writeFileSync(join(user, 'half.md'), '---\nname: half\n---\n') // no description: Claude Code won't load it
    writeFileSync(join(user, 'bad.md'), agent('bad name; rm'))  // not a valid agent name
    writeFileSync(join(user, '.hidden', 'secret.md'), agent('secret'))
    writeFileSync(join(team, 'security-auditor.md'), agent('security-auditor'))
    writeFileSync(join(team, 'README.md'), '# shared')
    symlinkSync(team, join(user, 'shared'))
    writeFileSync(join(repo, 'team-x', 'qa-agent.md'), agent('qa-agent'))
    writeFileSync(join(repo, 'team-x', 'FLOW.md'), '# flow')
    writeFileSync(join(repo, 'solo.md'), agent('solo')) // duplicate name
    expect(agentNames([user, repo, join(t, 'missing')])).toEqual(['qa-agent', 'security-auditor', 'solo'])
  })
})
