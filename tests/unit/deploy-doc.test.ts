import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DATABASE,
  DEFAULT_REGION,
  FUNCTIONS_ENV_FILE,
  WEB_ENV_FILE,
  deployTargets,
  webEnvValues,
} from '../../scripts/setup.mjs'

function readRepoFile(path: string) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
}

const deployDoc = readRepoFile('DEPLOY.md')

// DEPLOY.md repeats the guided setup for AI agents. These checks fail when the setup script
// changes a value that DEPLOY.md tells the agent to use.
describe('DEPLOY.md', () => {
  it('deploys the same targets as the setup script', () => {
    expect(deployDoc).toContain(`--only ${deployTargets(true).join(',')}`)
    expect(deployDoc).toContain(`--only ${deployTargets(false).join(',')}`)
  })

  it('writes the same env files and web app keys', () => {
    expect(deployDoc).toContain(WEB_ENV_FILE)
    expect(deployDoc).toContain(FUNCTIONS_ENV_FILE)
    expect(deployDoc).toMatch(/^FUNCTIONS_REGION=<region>$/m)
    const config = { apiKey: 'k', authDomain: 'd', projectId: 'p', appId: 'a' }
    for (const key of Object.keys(webEnvValues(config, DEFAULT_REGION))) {
      expect(deployDoc).toMatch(new RegExp(`^${key}=`, 'm'))
    }
  })

  it('suggests the same default region and creates the default database', () => {
    expect(deployDoc).toContain(`\`${DEFAULT_REGION}\``)
    expect(deployDoc).toContain(`"${DEFAULT_DATABASE}"`)
  })

  it('is linked from AGENTS.md, which CLAUDE.md imports', () => {
    expect(readRepoFile('AGENTS.md')).toContain('(DEPLOY.md)')
    expect(readRepoFile('CLAUDE.md')).toContain('@AGENTS.md')
  })

  it('is what the /deploy-tickness skill follows', () => {
    const skill = readRepoFile('.claude/skills/deploy-tickness/SKILL.md')
    expect(skill).toMatch(/^name: deploy-tickness$/m)
    expect(skill).toContain('(../../../DEPLOY.md)')
  })
})

// The tickness Claude Code plugin lives in plugins/tickness, so an install copies only the plugin and not the app's
// package.json. It carries its own copy of the /deploy-tickness skill, because an installed plugin cannot read files
// outside its folder. These checks fail when the copy drifts from .claude/skills/deploy-tickness/SKILL.md.
describe('tickness Claude Code plugin', () => {
  const plugin = JSON.parse(readRepoFile('plugins/tickness/.claude-plugin/plugin.json')) as { name: string }
  const marketplace = JSON.parse(readRepoFile('.claude-plugin/marketplace.json')) as {
    name: string
    plugins: { name: string; source: string }[]
  }

  it('ships the project skill unchanged, apart from the deeper link to DEPLOY.md', () => {
    const projectSkill = readRepoFile('.claude/skills/deploy-tickness/SKILL.md')
    const pluginSkill = readRepoFile('plugins/tickness/skills/deploy-tickness/SKILL.md')
    expect(pluginSkill).toContain('(../../../../DEPLOY.md)')
    expect(pluginSkill).toBe(projectSkill.replace('(../../../DEPLOY.md)', '(../../../../DEPLOY.md)'))
  })

  it('is listed by the marketplace from its own folder', () => {
    expect(marketplace.plugins).toEqual([expect.objectContaining({ name: plugin.name, source: './plugins/tickness' })])
  })

  it('has the install commands in the README', () => {
    const readme = readRepoFile('README.md')
    expect(readme).toContain('plugin marketplace add kacper-szewczyk/Tickness')
    expect(readme).toContain(`plugin install ${plugin.name}@${marketplace.name}`)
  })
})
