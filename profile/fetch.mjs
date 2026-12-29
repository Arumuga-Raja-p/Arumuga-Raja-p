// Reads public GitHub data and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const root = new URL('./', import.meta.url)
const { username } = JSON.parse(await readFile(new URL('config.json', root), 'utf8'))
const token = process.env.GITHUB_TOKEN

if (!token) {
  console.log('GITHUB_TOKEN is not set, so nothing was fetched. render.mjs will use saved data, or sample data if there is none.')
  process.exit(0)
}

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body)}`)
  }
  return body.data
}

const main = await gql(
  `query($login: String!, $prs: String!, $issues: String!) {
    user(login: $login) {
      followers { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date weekday contributionCount contributionLevel } }
        }
      }
    }
    prs: search(query: $prs, type: ISSUE) { issueCount }
    issues: search(query: $issues, type: ISSUE) { issueCount }
  }`,
  {
    login: username,
    prs: `author:${username} is:pr is:public`,
    issues: `author:${username} is:issue is:public`,
  },
)
if (!main.user) throw new Error(`GitHub user "${username}" was not found`)

// The API returns commits one year at a time.
const years = main.user.contributionsCollection.contributionYears
let commits = 0
if (years.length) {
  const fields = years.map(
    (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") {
      commitContributionsByRepository(maxRepositories: 100) { repository { isPrivate } contributions { totalCount } }
    }`,
  )
  const byYear = await gql(`query($login: String!) { user(login: $login) { ${fields.join('\n')} } }`, { login: username })
  // Private repositories are skipped, so a personal token and the workflow token give the same number.
  commits = Object.values(byYear.user)
    .flatMap((y) => y.commitContributionsByRepository)
    .filter((r) => !r.repository.isPrivate)
    .reduce((sum, r) => sum + r.contributions.totalCount, 0)
}

let stars = 0
let repos = 0
const languages = {}
let cursor = null
do {
  const { user } = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes { stargazerCount languages(first: 50) { edges { size node { name } } } }
        }
      }
    }`,
    { login: username, cursor },
  )
  const page = user.repositories
  repos = page.totalCount
  for (const repo of page.nodes) {
    stars += repo.stargazerCount
    for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size
  }
  cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null
} while (cursor)

const calendar = main.user.contributionsCollection.contributionCalendar
const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE']
const data = {
  stats: { commits, prs: main.prs.issueCount, issues: main.issues.issueCount, stars, repos },
  followers: main.user.followers.totalCount,
  languages,
  calendar: {
    total: calendar.totalContributions,
    weeks: calendar.weeks.map((w) =>
      w.contributionDays.map((d) => ({
        date: d.date,
        weekday: d.weekday,
        count: d.contributionCount,
        level: LEVELS.indexOf(d.contributionLevel),
      })),
    ),
  },
}

await mkdir(new URL('data/', root), { recursive: true })
await writeFile(new URL('data/github.json', root), JSON.stringify(data, null, 2) + '\n')
console.log('Saved profile/data/github.json', data.stats, `followers ${data.followers}, contributions ${data.calendar.total}`)
