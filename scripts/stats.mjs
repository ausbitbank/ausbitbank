#!/usr/bin/env node
/**
 * Generates the profile README stats cards from the GitHub GraphQL API.
 *
 * Usage:
 *   GITHUB_TOKEN=$(gh auth token) node scripts/stats.mjs
 *
 * Outputs: assets/stats.svg, assets/languages.svg, assets/signal.svg, and
 * refreshes the "★ N" sub-line of each featured-build card in README.md.
 */

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const LOGIN = process.env.GITHUB_LOGIN || "ausbitbank";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!TOKEN) {
  console.error("GITHUB_TOKEN or GH_TOKEN is required.");
  process.exit(1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "assets");

const C = {
  bg: "#0A0A12",
  border: "#2A2A44",
  fg: "#E0E0FF",
  dim: "#8888AA",
  faint: "#55556E",
  cyan: "#00FFFF",
  pink: "#FF1493",
  yellow: "#FFE500",
  purple: "#BF00FF",
  green: "#39FF14",
  orange: "#FF6600",
  blue: "#5B8CFF",
};

const LANG_COLORS = [
  C.cyan,
  C.pink,
  C.yellow,
  C.purple,
  C.green,
  C.orange,
  C.blue,
  "#FF4466",
  "#8B8BFF",
  C.faint,
];

const MONO =
  "'IBM Plex Mono', ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";

const nf = new Intl.NumberFormat("en-US");
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const query = /* GraphQL */ `
  query ($login: String!) {
    user(login: $login) {
      login
      name
      followers {
        totalCount
      }
      publicRepos: repositories(
        first: 1
        ownerAffiliations: OWNER
        privacy: PUBLIC
      ) {
        totalCount
      }
      repositories(
        first: 100
        ownerAffiliations: OWNER
        privacy: PUBLIC
        isFork: false
      ) {
        totalCount
        nodes {
          name
          stargazerCount
          forkCount
          languages(
            first: 10
            orderBy: { field: SIZE, direction: DESC }
          ) {
            edges {
              size
              node {
                name
                color
              }
            }
          }
        }
      }
      contributionsCollection {
        totalCommitContributions
        totalIssueContributions
        totalPullRequestContributions
        totalPullRequestReviewContributions
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              weekday
            }
          }
        }
      }
    }
  }
`;

async function fetchData() {
  const [response, profileResponse] = await Promise.all([
    fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `bearer ${TOKEN}`,
        "Content-Type": "application/json",
        "User-Agent": `${LOGIN}-profile-stats`,
      },
      body: JSON.stringify({ query, variables: { login: LOGIN } }),
    }),
    fetch(`https://api.github.com/users/${LOGIN}`, {
      headers: {
        Authorization: `bearer ${TOKEN}`,
        "User-Agent": `${LOGIN}-profile-stats`,
      },
    }),
  ]);

  const payload = await response.json();
  if (!response.ok || payload.errors) {
    throw new Error(
      `GitHub API error (${response.status}): ${JSON.stringify(payload.errors ?? payload)}`,
    );
  }

  const user = payload.data.user;
  if (profileResponse.ok) {
    const profile = await profileResponse.json();
    user.publicRepos.totalCount = profile.public_repos;
  }
  return user;
}

function summarise(user) {
  const repos = user.repositories.nodes;

  const stars = repos.reduce((sum, repo) => sum + repo.stargazerCount, 0);

  const languageBytes = new Map();
  for (const repo of repos) {
    for (const edge of repo.languages.edges) {
      const name = edge.node.name;
      languageBytes.set(name, (languageBytes.get(name) ?? 0) + edge.size);
    }
  }

  const totalBytes = [...languageBytes.values()].reduce((a, b) => a + b, 0);
  const languages = [...languageBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([name, bytes], index) => ({
      name,
      bytes,
      share: bytes / totalBytes,
      color: LANG_COLORS[index] ?? C.faint,
    }));

  const shownShare = languages.reduce((sum, lang) => sum + lang.share, 0);
  languages.push({
    name: "Other",
    bytes: totalBytes * (1 - shownShare),
    share: 1 - shownShare,
    color: C.faint,
  });

  const days = user.contributionsCollection.contributionCalendar.weeks
    .flatMap((week) => week.contributionDays)
    .sort((a, b) => a.date.localeCompare(b.date));

  const today = new Date().toISOString().slice(0, 10);
  const past = days.filter((day) => day.date <= today);

  let longest = 0;
  let run = 0;
  for (const day of past) {
    if (day.contributionCount > 0) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }

  let cursor = past.length - 1;
  if (past[cursor]?.contributionCount === 0) cursor -= 1;
  let current = 0;
  while (cursor >= 0 && past[cursor].contributionCount > 0) {
    current += 1;
    cursor -= 1;
  }

  const last30 = past.slice(-30);
  const activeIn30 = last30.filter((day) => day.contributionCount > 0).length;
  const busiest = past.reduce(
    (best, day) => (day.contributionCount > best.contributionCount ? day : best),
    { date: "", contributionCount: 0 },
  );

  return {
    login: user.login,
    name: user.name,
    repoStars: new Map(repos.map((repo) => [repo.name, repo.stargazerCount])),
    followers: user.followers.totalCount,
    publicRepos: user.publicRepos.totalCount,
    originals: user.repositories.totalCount,
    stars,
    contributions:
      user.contributionsCollection.contributionCalendar.totalContributions,
    commits: user.contributionsCollection.totalCommitContributions,
    issues: user.contributionsCollection.totalIssueContributions,
    pullRequests: user.contributionsCollection.totalPullRequestContributions,
    reviews: user.contributionsCollection.totalPullRequestReviewContributions,
    languages,
    totalBytes,
    days,
    past,
    currentStreak: current,
    longestStreak: longest,
    activeDays: past.filter((day) => day.contributionCount > 0).length,
    activeIn30,
    last30,
    last30Total: last30.reduce((sum, day) => sum + day.contributionCount, 0),
    busiest,
    maxDay: past.reduce(
      (max, day) => Math.max(max, day.contributionCount),
      0,
    ),
  };
}

const frame = (width, height, accent = C.cyan) => `
  <defs>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.16"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" stroke="#9A9AFF" stroke-opacity="0.045"/>
    </pattern>
    <clipPath id="card"><rect width="${width}" height="${height}" rx="14"/></clipPath>
  </defs>
  <g clip-path="url(#card)">
    <rect width="${width}" height="${height}" fill="${C.bg}"/>
    <rect width="${width}" height="${height}" fill="url(#grid)"/>
    <ellipse cx="${width - 40}" cy="10" rx="${width * 0.55}" ry="${height * 0.9}" fill="url(#glow)"/>
  </g>
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="14" stroke="${C.border}"/>
  <path d="M18 30V18H30" stroke="${accent}" stroke-width="1.6" opacity="0.9"/>`;

const header = (width, title, right) => `
  <text x="30" y="40" fill="${C.cyan}" font-size="11" letter-spacing="2.2">${esc(title)}</text>
  <text x="${width - 30}" y="40" fill="${C.dim}" font-size="9" letter-spacing="1.6" text-anchor="end">${esc(right)}</text>
  <rect x="30" y="52" width="${width - 60}" height="1" fill="${C.border}"/>`;

const svg = (width, height, body) => `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img">
  <title>${esc(LOGIN)} GitHub stats</title>
${body}
  <g font-family="${MONO}">${""}</g>
</svg>
`;

function statCard(data) {
  const width = 440;
  const height = 240;

  const metrics = [
    { label: "CONTRIBUTIONS", value: nf.format(data.contributions), color: C.cyan },
    { label: "STARS EARNED", value: nf.format(data.stars), color: C.yellow },
    { label: "PUBLIC REPOS", value: nf.format(data.publicRepos), color: C.pink },
    { label: "FOLLOWERS", value: nf.format(data.followers), color: "#C77DFF" },
  ];

  const cells = metrics
    .map((metric, index) => {
      const x = index % 2 === 0 ? 30 : 230;
      const y = index < 2 ? 100 : 172;
      return `
      <text x="${x}" y="${y}" fill="${metric.color}" font-size="33" font-weight="600" letter-spacing="-0.5">${esc(metric.value)}</text>
      <text x="${x}" y="${y + 17}" fill="${C.dim}" font-size="9" letter-spacing="1.5">${esc(metric.label)}</text>
      <rect x="${x}" y="${y + 27}" width="22" height="2" fill="${metric.color}" opacity="0.5"/>`;
    })
    .join("");

  const body = `
  ${frame(width, height, C.cyan)}
  <g font-family="${MONO}">
    ${header(width, "// GITHUB TELEMETRY", "LAST 12 MONTHS")}
    ${cells}
    <rect x="30" y="204" width="${width - 60}" height="1" fill="${C.border}"/>
    <text x="30" y="223" fill="${C.dim}" font-size="9" letter-spacing="0.4">${esc(
      `${nf.format(data.commits)} commits · ${nf.format(data.pullRequests)} PRs · ${nf.format(data.issues)} issues`,
    )}</text>
    <text x="${width - 30}" y="223" fill="${C.faint}" font-size="9" letter-spacing="1.2" text-anchor="end">@${esc(data.login)}</text>
  </g>`;

  return svg(width, height, body);
}

function languagesCard(data) {
  const width = 440;
  const height = 240;
  const barX = 30;
  const barW = width - 60;
  const barY = 72;
  const barH = 13;

  let offset = 0;
  const segments = data.languages
    .map((lang) => {
      const segment = `<rect x="${(barX + offset * barW).toFixed(2)}" y="${barY}" width="${Math.max(lang.share * barW, 2).toFixed(2)}" height="${barH}" fill="${lang.color}"/>`;
      offset += lang.share;
      return segment;
    })
    .join("");

  const legend = data.languages
    .map((lang, index) => {
      const column = index < 4 ? 0 : 1;
      const row = index % 4;
      const x = column === 0 ? 30 : 230;
      const y = 128 + row * 27;
      const percent =
        lang.share >= 0.1
          ? `${Math.round(lang.share * 100)}%`
          : `${(lang.share * 100).toFixed(1)}%`;
      return `
      <rect x="${x}" y="${y - 8}" width="8" height="8" rx="1.5" fill="${lang.color}"/>
      <text x="${x + 16}" y="${y}" fill="${C.fg}" font-size="11" letter-spacing="0.2">${esc(lang.name)}</text>
      <text x="${column === 0 ? 192 : 392}" y="${y}" fill="${C.dim}" font-size="10" text-anchor="end">${esc(percent)}</text>`;
    })
    .join("");

  const body = `
  ${frame(width, height, C.pink)}
  <defs>
    <clipPath id="bar"><rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}"/></clipPath>
  </defs>
  <g font-family="${MONO}">
    ${header(width, "// TOP LANGUAGES", "BY BYTES")}
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="#161626"/>
    <g clip-path="url(#bar)">${segments}</g>
    ${legend}
    <text x="30" y="223" fill="${C.dim}" font-size="9" letter-spacing="0.4">${esc(
      `${data.originals} original repos · ${(data.totalBytes / 1024 / 1024).toFixed(1)} MB of code`,
    )}</text>
    <text x="${width - 30}" y="223" fill="${C.faint}" font-size="9" letter-spacing="1.2" text-anchor="end">@${esc(data.login)}</text>
  </g>`;

  return svg(width, height, body);
}

function signalCard(data) {
  const width = 900;
  const height = 250;

  const chartX = 52;
  const chartRight = 622;
  const baseline = 190;
  const chartTop = 90;
  const pitch = 19;
  const barW = 12;

  const last30 = data.last30;
  const max = Math.max(...last30.map((day) => day.contributionCount), 1);
  const peakIndex = last30.reduce(
    (best, day, index) =>
      day.contributionCount > last30[best].contributionCount ? index : best,
    0,
  );

  const monthNames = [
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
    "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
  ];
  const shortDate = (date) => {
    const [, month, day] = date.split("-");
    return `${monthNames[Number(month) - 1]} ${day}`;
  };

  let bars = "";
  let ticks = "";
  let peakLabel = "";

  last30.forEach((day, index) => {
    const count = day.contributionCount;
    const barH =
      count === 0 ? 2 : Math.max(3, (count / max) * (baseline - chartTop));
    const x = chartX + index * pitch + (pitch - barW) / 2;
    const y = baseline - barH;
    const isPeak = index === peakIndex && count > 0;
    const alpha = isPeak ? 1 : 0.3 + 0.55 * (count / max);
    const fill = count === 0 ? "#1B1B2E" : isPeak ? C.yellow : C.cyan;
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${barH.toFixed(1)}" rx="2" fill="${fill}" opacity="${alpha.toFixed(2)}"/>`;

    if (isPeak) {
      peakLabel = `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 7).toFixed(1)}" fill="${C.yellow}" font-size="9" text-anchor="middle" letter-spacing="0.5">${esc(count)}</text>`;
    }

    if (index % 7 === 0) {
      ticks += `<text x="${(x + barW / 2).toFixed(1)}" y="${baseline + 17}" fill="${C.faint}" font-size="8.5" text-anchor="middle" letter-spacing="0.8">${shortDate(day.date)}</text>`;
    }
  });

  const dividerX = 700;
  const stats = [
    {
      label: "CURRENT STREAK",
      value: `${data.currentStreak}`,
      suffix: data.currentStreak === 1 ? "day" : "days",
      color: C.yellow,
      y: 100,
    },
    {
      label: "LONGEST (12M)",
      value: `${data.longestStreak}`,
      suffix: "days",
      color: C.pink,
      y: 152,
    },
    {
      label: "ACTIVE DAYS",
      value: `${data.activeIn30}`,
      suffix: "/ 30",
      color: C.cyan,
      y: 204,
    },
  ]
    .map(
      (stat) => `
    <text x="${dividerX + 24}" y="${stat.y}" fill="${stat.color}" font-size="30" font-weight="600" letter-spacing="-0.5">${esc(stat.value)} <tspan fill="${C.dim}" font-size="10" font-weight="400" letter-spacing="1">${esc(stat.suffix)}</tspan></text>
    <text x="${dividerX + 24}" y="${stat.y + 15}" fill="${C.dim}" font-size="9" letter-spacing="1.4">${esc(stat.label)}</text>`,
    )
    .join("");

  const updated = new Date()
    .toLocaleDateString("en-AU", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    })
    .toUpperCase();

  const body = `
  ${frame(width, height, C.cyan)}
  <g font-family="${MONO}">
    ${header(width, "// CONTRIBUTION SIGNAL", "LAST 30 DAYS")}
    <line x1="${chartX}" y1="${chartTop}" x2="${chartRight}" y2="${chartTop}" stroke="${C.border}" stroke-dasharray="3 5"/>
    <line x1="${chartX}" y1="${baseline + 0.5}" x2="${chartRight}" y2="${baseline + 0.5}" stroke="${C.border}"/>
    <text x="${chartX - 8}" y="${chartTop + 3}" fill="${C.faint}" font-size="8" text-anchor="end">${max}</text>
    <text x="${chartX - 8}" y="${baseline + 3}" fill="${C.faint}" font-size="8" text-anchor="end">0</text>
    ${bars}
    ${peakLabel}
    ${ticks}
    <rect x="${dividerX}" y="78" width="1" height="136" fill="${C.border}"/>
    ${stats}
    <text x="52" y="${height - 17}" fill="${C.dim}" font-size="9" letter-spacing="0.6">${esc(
      `PEAK ${data.busiest.contributionCount} · ${shortDate(data.busiest.date)} ${data.busiest.date.slice(0, 4)}`,
    )}</text>
    <text x="${width - 30}" y="${height - 17}" fill="${C.faint}" font-size="9" letter-spacing="1" text-anchor="end">${esc(
      `${nf.format(data.last30Total)} IN 30 DAYS · UPDATED ${updated}`,
    )}</text>
  </g>`;

  return svg(width, height, body);
}

/**
 * Updates the "★ N" sub-line of each featured-build card in README.md with the
 * repo's current stargazer count. A card is a `<td>…</td>` block; its repo is
 * read from the card's `data-repo="<owner>/<repo>"` attribute (falling back to
 * the first github.com/<LOGIN>/<repo> link inside the card). Cards whose repo
 * is not in repoStars (or that have no star marker) are left untouched.
 */
function refreshFeaturedStars(readme, repoStars) {
  const link = new RegExp(`github\\.com/${LOGIN}/([A-Za-z0-9._-]+)`);
  return readme.replace(/<td[\s\S]*?<\/td>/g, (card) => {
    const repo =
      card.match(/data-repo="[^/"]+\/([^"]+)"/)?.[1] ?? card.match(link)?.[1];
    const stars = repo && repoStars.get(repo);
    if (stars === undefined) return card;
    return card.replace(/★\s+\d[\d,]*/, `★ ${stars}`);
  });
}

const user = await fetchData();
const data = summarise(user);

await writeFile(join(OUT, "stats.svg"), statCard(data));
await writeFile(join(OUT, "languages.svg"), languagesCard(data));
await writeFile(join(OUT, "signal.svg"), signalCard(data));

const readmePath = join(ROOT, "README.md");
const readme = await readFile(readmePath, "utf8");
const refreshed = refreshFeaturedStars(readme, data.repoStars);
if (refreshed !== readme) await writeFile(readmePath, refreshed);

console.log(
  `Wrote stats.svg, languages.svg, signal.svg` +
    (refreshed !== readme ? " and refreshed README featured stars" : "") +
    ` for @${data.login} — ${data.contributions} contributions, ` +
    `${data.stars} stars, ${data.currentStreak}d current streak / ` +
    `${data.longestStreak}d longest.`,
);
