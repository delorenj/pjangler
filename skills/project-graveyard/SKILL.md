---
name: project-graveyard
description: >-
  Autopsy abandoned, unfinished, or old side projects from git history, find
  patterns, and decide what to finish, revive, resurrect, or finally ship. Use
  when asked to run the graveyard, why projects never finish, which registered
  projects are dead, why the registry says active but nobody touches it, or
  before pj init of something new that may have been started already.
license: Apache-2.0
metadata:
  author: "Shubham Saboo"
  source: "https://github.com/Shubhamsaboo/awesome-llm-apps/tree/main/agent_skills/project-graveyard"
  adaptation: "adapted for pjangler (PJAN-247)"
---

# Project Graveyard

Scan local projects, infer why they stopped from git history, identify patterns,
and offer one evidence-backed resurrection. The scan is local and never writes
inside a scanned repository. A world-check, if requested, uses external sources.

## When to use

- Abandoned, unfinished, or old side projects; what to finish or finally ship.
- Why projects never finish; which registered projects are dead; registry says
  active but nobody touches it.
- Before `pj init` for a new idea, check for a prior attempt.

Not for disk cleanup, remote GitHub archive administration, or a deep history
analysis of one particular repository.

## Run it

```bash
pj graveyard
pj graveyard ~/dev ~/projects
```

No roots scans the pjangler registry, never a home-directory sweep. Explicit
roots scan the filesystem, as in the upstream tool. Registered paths are
annotated with their project IDs in either mode. An unavailable registry is an
error when no roots were supplied.

- `--registry <location>` selects the registry; `--days <n>` sets the silence
  threshold (default 45); `--max <n>` caps how many repos are read (default 60).
- `--json <path>` writes the machine-readable report; in `--include-automated`
  mode no JSON file is written if there are no dead repos, matching the historical
  upstream behavior (upstream changed this in December 2026).
  `--redact` replaces project names with `project-1..n`; `--no-art` suppresses artwork.
- `--me <email>` claims an additional git identity (repeatable); the global
  and local git user emails are also used. `--include-foreign` includes repos
  otherwise skipped when fewer than 20% of commits are yours.
- Automated activity is excluded: subjects shared by at least three scanned repos
  within seven days, migration and template sync subjects, checkpoint subjects,
  and authors ending in `[bot]`. `--sweep-min <n>` changes the repo threshold;
  `--ignore-subject <regex>` adds a repeatable case-insensitive subject pattern.
  `--include-automated` restores the original liveness and report format.
  JSON reports expose `automated_commits_ignored` and each repo's `last_any`.
- State is on by default at `~/.config/pjangler/graveyard.json`, respecting
  `XDG_CONFIG_HOME`; `PJ_GRAVEYARD_STATE` overrides the path. Use `--state
  <file>` to select a file or `--no-state` to disable state.

Archived registry projects are counted separately, not autopsied as dead or
chosen for resurrection; planned projects are skipped as not started. Active
projects classified dead are registry drift: raise them in the census/patterns.
The JSON report includes `registry_drift`; redact names when sharing.

## Reading and interviewing

The census, dead projects, patterns, and top three by pulse (resurrectability)
are evidence-based guesses, not verdicts. Read `references/causes-of-death.md`
before writing the report and quote each diagnosis's evidence. For `unknown` or
`slow_fade`, ask one question per project, at most two or three questions total.
Label git-derived claims **(forensic)** and user testimony **(confirmed)**;
testimony beats inference, so update the tombstone too.

## Tombstone report

1. **Census:** deaths, combined lifespan, oldest corpse, and registry drift.
2. **Tombstones:** worst-to-best pulse, with name, lifespan, commits, cause,
   evidence, and a one-line epitaph. Above about ten corpses, give full entries
   to the six to eight most interesting and group the rest in one line.
3. **Patterns:** quote scan numbers and add observations the scanner cannot see.
4. **Resurrection:** pick one, or explain why none is worth digging up.

Only the resurrection pick gets an ASCII tombstone card; the others remain
lines. Center text, keep the card under 44 columns, and put the epitaph last.
If the graveyard is empty, there is no card.

```text
        .------------------------.
       /                          \
      |        tab-sensei          |
      |      Apr — May 2026        |
      |   54 commits · 12 days     |
      |                            |
      |   died of deploy fear      |
      |                            |
      |   "It worked. It just      |
      |     never shipped."        |
   ___|____________________________|___
      ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
```

Epitaphs must be traceable to scan evidence. Punch at the pattern, not the
person; dry beats wacky, one sentence, no unearned puns. Give a project respect
when it deserves it. Offer `--redact` when the report will be shared.

## Resurrection

Choose the highest pulse unless the idea is dead in the world too. Read its
README and skim its code, then perform a world-check: search whether its blocker
has become easier and whether others have shipped the idea. Cite findings;
consider shipping for oneself or leaving it buried if the window has closed.

Use the per-cause strategy in the reference. Give at most seven concrete steps,
ending in something shipped (URL, release, or published package). Step 0 is
confirming the install and entry point still run; step 1 must be completable
today. Ask before touching the repo and offer to start step 1. If the user no
longer cares, the world moved on, or every candidate is weak, say so: the
patterns alone can be the useful ending.

When the user commits to a resurrection, record the project ID or path:

```bash
pj graveyard --mark-resurrected <project-id-or-path>
```

## Relapse watch

Stateful scans report whether resurrected projects hold or go silent again;
more than 14 silent days after resurrection is relapse. Ask the user to
recommit or bury honestly rather than prescribe a third attempt. This is a
report on a scan, not an automatic follow-up or schedule.

## Necromancer mode

Before scaffolding a new idea, run `pj graveyard --match <text>`. This read-only
lookup uses the last state scan and registry names/descriptions; it does not
scan. Mention a matching dead or archived project once, with its cause and
pulse, and let the user choose; do not block or prompt uninvited. `pj init`
provides a brief hint for matching dead projects when a usable prior scan exists.
Do not claim a percentage completed or reusable code without examining it.

## In 33GOD

Turn agreed resurrection steps into tickets on the project's own board via
`px`, not a parallel todo list. To bury a project honestly, set `"status":
"archived"` in its `.project.json` and run `pj reindex <id>`. Raise an
active-but-dead registry drift explicitly for a decision.

## Gotchas

- An accidental git repository at a root such as `~/Desktop` can make a
  filesystem census look absurd; nested repositories are handled.
- Ownership depends on git emails; use `--me` for other identities before
  concluding a project is foreign.
- Dead is a threshold, not truth. Finished detection uses deployment config,
  pushed history, and a README; verify intent before eulogizing a stable tool.
- One-day projects are often experiments, not failures. Surface their number,
  not an accusation against each one.
- Do not resurrect by default. The report is the product; resurrection is an
  offer, and some projects should stay buried.
