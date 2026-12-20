Wire a frontier coding agent straight into an engineering tracker, and the first week feels like sorcery. Then it picks up its first real cross-service ticket, and the thread turns into a scene every production team now recognizes:

> **Agent:** *"All changes complete, tests passing, ready to ship!"*  
> **Engineer:** *"I pulled the diff: you edited unauthorized directories, none of our 48 staging microservices ever ran together, and a background loop just burned 400K equivalent tokens."*  
> **Agent:** *"Apologies! Let me try another approach — also, context compaction quietly dropped last night's architectural constraints."*

That failure is not a quirk of one model release. It marks the structural hinge of 2026: **AI is moving from the era of the super-individual into the era of the super-organization.**

Every six months since 2023, the industry has minted a fresh buzzword: **Prompt → Context → MCP → Skill → Agent & First Loop → Control Plane → The Second Loop (CRSI)**. From the outside, it looks like marketing churn. Line those words up against real software delivery, and they read like an incident log: **each layer was forced into existence at the exact point where the layer beneath it cracked in production.**

Borrowing the classic single-loop vs. double-loop distinction from organizational learning, the split stays crisp: the **First Loop** edits business code inside fixed rules to finish a single ticket; the **Delivery Control Plane (`Hₙ`)** wrapped around it is not a makeshift "1.5 Loop" — it is the deterministic chassis that holds team delivery order and compresses friction; the true **Second Loop** feeds daily production friction back to evolve the control plane and rules themselves.

## From Prompt to Context: Working memory beats clever phrasing

In 2023, the field bet on **Prompt Engineering**, assuming bad output meant imprecise wording. One week inside a real multi-repo codebase cures that illusion. The model understands plain prose; what it lacks is the room — the contracts across twenty repositories, last week's architectural decisions, and which staging tables must never be mutated blindly.

By mid-2025, Andrej Karpathy captured the pivot cleanly: treat the LLM as a new kind of CPU and its context window as RAM. **Context Engineering** is no longer wordsmithing; it is the systems craft of loading just the right state into working memory for the next step.

Yet the moment you run multi-hour tasks in production, context engineering hands you a deeply counter-intuitive bill.

During our enterprise fork of the open-source workspace [Multica](https://github.com/multica-ai/multica), we audited a 14-day production window (November 19 to December 3, 2026: 91 active root issues, 2,087 runs, 990 million equivalent tokens; across 1,618 cache-billed runs, weighted prompt-cache hit rate sat at **95.59%**). Intuition says a 95%+ hit rate should make input cost disappear. When we broke down the ledger, the result stopped the room: **even discounted tenfold at `0.1×`, `cache_read` still accounted for 51.4% of total spend.**

On our 32-turn mixed long-session benchmark (`M0`), the mirage was starker still. The session posted a **97.2%** cache hit rate yet burned **4.425 million equivalent tokens** — **3.23 million (73.0%)** of it pure `0.1×` cache reads. Across 269 requests, the agent was re-hauling a bloated 100K-to-236K prefix over and over, slamming into five hard compaction cliffs along the way.

Brute-force trimming backfired just as sharply. When we slashed first-turn instructions in half (`-50.4%`) and accidentally clipped compact CLI navigation hints, the agent fragmented 15 tool calls into 24, driving total cost **up by +6.2% to +8.7%**.

!! Real context economics is a three-factor product: Cache Hit × Prefix Size × Request Count. Celebrating a 97% hit rate while hauling a 200K prefix across 269 turns is celebrating engine efficiency on a truck loaded with scrap iron.

What finally cut that 32-turn benchmark by **75.3%** (from 4,425K down to **1,091K equivalent tokens**, 269 requests down to 95, zero hard compaction cuts) was unglamorous systems plumbing: stripping dynamic timestamps and 1.30 MB of duplicate skill injections to guarantee byte-stable prefixes, applying four-level incremental deduplication, locking warm-pool roots to lift warm cache hits from **0% to 100%**, and automatically resetting idle sessions past 60 minutes and 150K tokens to dodge 523K–637K cold-rebuild penalties.

## MCP, Skills, and the half-life of scaffolding

Context alone leaves the model an advisor behind glass. To read logs, open pull requests, and inspect staging services, it needs live tools. When Anthropic introduced the [Model Context Protocol (MCP)](https://www.anthropic.com/news/model-context-protocol) in November 2024, it standardized the electrical socket so teams stopped writing bespoke glue code for every tool and every agent runtime.

Plugging in twenty tools, however, does not mint a seasoned engineer. Senior judgment lives in knowing which directory triggers integration checks, which schema migrations require review, and where to look first when a queue stalls. That gap produced [Agent Skills](https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills) in October 2025: packaging team playbooks, checklists, and path-triggered micro-rules as reusable procedural knowledge loaded on demand.

Many teams stop right here — and walk straight into **scaffolding half-life**.

Rules written to keep last year's models on the rails pile up into tens of kilobytes of permanent system prose. When stronger models arrive, half of that hand-holding stops adding quality while continuing to levy the `0.1×` prefix tax on every turn. In November 2026, researchers from Google Cloud AI, Google DeepMind, and Penn State quantified this cross-model decay in [arXiv:2611.18856](https://arxiv.org/abs/2611.18856): when a harness evolved on **Claude Opus 5.5** was dropped straight onto **Gemini 3.8 Flash**, it scored **below Gemini's unevolved seed harness in all four domains** — losing **5.48 points** in agentic workspace tasks (`68.41` vs. seed `73.89`). Reading bare harness code alone cannot tell you which rule was a temporary crutch for an older model and which is a true domain invariant.

In December 2026, we ran a 72-trial double-blind ablation on our battle-tested internal agent profiles (iterated past `v90`), cutting core profiles by **36% to 56.6%** and deduplicating 87 enterprise repo guides by **72.8%**. Evaluation scores held flat (**84.62 vs. 84.44**). (The funniest obstacle was our own legacy unit tests: roughly ten static checks asserted exact English phrasing inside old prompts, turning red the moment we deleted redundant advice.) Those profiles have since iterated past `v107`, with the same subtraction discipline baked into release hygiene.

A thick folder of skills is not proof of maturity. Any skill library that cannot shrink as models improve turns into expensive sediment.

## Agent, Harness, and the ceiling of the First Loop

Place a frontier model, curated context, MCP sockets, and Skills inside a single *Think → Tool → Observe* cycle and you get an **Agent**. Everything bolted around the model to manage shells, filesystems, compaction, and cross-turn state is the **Harness** — summarized cleanly as `Agent = Model + Harness`. Anthropic laid out the patterns for surviving multi-session boundaries in [Effective harnesses for long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents); in February 2026, OpenAI's [Harness engineering](https://openai.com/index/harness-engineering/) put the operating thesis into four words: *Humans steer, agents execute.*

Whether you run Agy, Claude Code, Codex, or the consumer agent OpenClaw we examined in Part 1 of this series ([*Autumn Comes for OpenClaw*](/essays/autumn-comes-for-openclaw)), control theory puts them all in the same ring: the **First Loop**. They govern the inner turn between a model and local tools, and they carried the defining pitch of 2023–2025 — the **super-individual** — to its peak: one engineer, one terminal, one frontier model producing the output of a small squad.

| Layer / Concept | What It Solves | Where It Cracks in Production | Paradigm |
| --- | --- | --- | --- |
| **Prompt** (2023) | Better phrasing for single-turn answers | Blind to repo state, constraints, and team history | Super-Individual |
| **Context** (2024–25) | Working memory & byte-stable KV caching | Bloated prefixes dominate 51%–73% of bills; passive text cannot act | Super-Individual |
| **MCP & Skills** (2024–25) | Unified tool sockets + reusable team playbooks | Old-model rules decay into permanent "scaffolding cache tax" | Super-Individual |
| **Agent & Harness (First Loop)** | Single-session *Think → Tool → Observe* loop | Self-grading sycophancy, compounding error, missing env, 81.7% rework | Super-Individual Ceiling |
| **Delivery Control Plane (`Hₙ`)** | Deterministic FSM, hard gates, structured HITL, 48-svc lane | Static rules still accumulate friction and decay over time | **Super-Organization Base** |
| **The Second Loop (`CRSI + SIM`)** | Friction `Φₙ` → `Evolve − Prune` → tamper-locked ratchet | Bare harnesses decay across model swaps; root causes alone fail; rulers drift | **Super-Organization Moat `(H, SIM)`** |

[[figure-1]]

That very strength is where the solo paradigm stalls. As [Multica](https://github.com/multica-ai/multica) notes in its homage to the 1960s time-sharing operating system Multics, software engineering remained single-threaded for decades: one person, one branch, one private chat window. First-Loop agents amplified each lone node tenfold while leaving everything *between* nodes stuck in the Stone Age. Push those solo agents into a multi-service production team, and they fracture along five hard seams:

- **The self-grading sycophancy trap**: For tomorrow's brand-new ticket, there is no hidden benchmark test suite waiting in a container. Left to judge itself, a single agent readily mocks out tenant checks or write paths and reports all green.
- **Compounding error across stages**: Even an 80% reliable stage chained across five delivery gates — requirement, design, implementation, integration, review — collapses to **32.8%** end-to-end unattended reliability (`0.8` to the fifth power).
- **The rework blast radius**: Across those 91 production root issues in the 14-day window, zero-rework tickets used just **18.3%** of total compute (averaging 11.3 runs per issue). Issues requiring one or more reworks consumed **81.7%** of the entire platform's spend — and the 18 tickets with two or more reworks ate **47.2%** on their own, averaging **60.9 runs per ticket**.
- **The missing test environment**: Forty-eight Java and .NET microservices do not boot on a laptop. Waiting fifteen minutes per staging deploy destroys feedback cadence and corrupts shared test boxes.
- **Session amnesia**: Spending ten minutes correcting an agent in your terminal today does nothing to stop a fresh session from repeating the exact same mistake tomorrow morning.

Stated with Ohm's-law intuition, the **delivery equation** for round `n` exposes the cliff cleanly:

> **`Rₙ = (Cₙ × Eₙ(M)) / Fₙ`** (verified output passing `Gate(Rₙ)` only, `Fₙ ≥ 1`)

Solo builders fly because `C × E(M)` is high while organizational friction `Fₙ` sits near `1`. Drop fifty super-individuals into one shared multi-service estate and denominator `Fₙ` (legacy debt, missing test environments, rework loops, coordination stalls) explodes. One deliberate boundary keeps the math honest: **necessary governance — signoffs, independent checks, concurrency locks — never belongs in denominator `Fₙ`**, or the equation would falsely reward deleting code review. Instead, governance lives inside `Gate(Rₙ)`: unverified output simply does not count toward `Rₙ`, while `Fₙ` tracks pure friction.

!! The First Loop writes code fluently, but it cannot carry production delivery — an agent declaring a task done is never evidence that a system is ready to ship.

## Delivery Control Plane: Welding a deterministic chassis around swappable engines

As of late December 2026, on top of open-source [Multica](https://github.com/multica-ai/multica) (synced through upstream `v0.16.1`), we have accumulated **10,000+ fork commits** and **63 Architecture Decision Records (ADRs)** to build a deterministic chassis around those underlying CLIs — the **[Delivery Control Plane `Hₙ = ⟨Cₙ, Eₙ, Fₙ⟩`](https://space.seasonsolt.com/decks/multica-second-loop/)**.

This layer is not the Second Loop yet: it does not rewrite its own rules. It houses swappable First-Loop engines (`Agy`, `Claude Code`, `Codex`, `Pi`) inside deterministic Go and TypeScript to drive `Fₙ` down and enforce `Gate(Rₙ)`, while emitting unresolved friction as structured error signals `Φₙ` for the outer evolution loop.

### Mechanical truth over verbal claims

An independent five-stage `DeliveryStage` state machine (*requirement → design → execution → review → done*) keeps humans in charge of key signoffs while leaving **production release strictly to humans**. Between stages, the agent's prose carries zero weight: handoffs pass only on verified SHA-256 workspace manifests, target-branch trial merges, `409` review workspace locks, **sub-millisecond multi-language static contract gates** (catching SQL parameter mismatches, missing `WHERE` clauses, and cross-repo RPC drift before handoff), and verified preview receipts. To keep governance from calcifying into bureaucracy, three low-friction lanes ship beside the locks: small edits complete inside the design turn, low-risk changes skip redundant full QA, and post-signoff tweaks sync forward without full re-signoff. Delivery docs split into a **human signoff layer and an agent implementation layer**, paired with **dedicated tester work issues and release-batch checklists** inside the same verifiable thread.

### Structured threads instead of terminal stalls

When a raw CLI hits a missing password or ambiguous edge case, it prints free text into a console nobody is watching. The control plane defines 10 typed `WaitingOn` states: if three parallel subtasks hit the same missing credential, the platform deduplicates them into a single prompt; secrets enter via isolated runtime environment variables, never plaintext chat; staging database writes require explicit SQL preview approval; and a live `Steer` control lets an engineer correct a drifting run mid-flight instead of waiting twenty minutes for a timeout.

### Daemon supervision and a 48-service live lane

Before launching the CLI, the daemon runs **0-Token preflight readiness checks** and **quiet verification output folding** (collapsing passing multi-module build logs to a single receipt line). Mid-run, it layers **4-mode semantic stuck-loop breakers** (same-error loop, ping-pong edits, read-only spin, text stall) alongside `7` pathological loop breakers, `3/4/8` compaction guards, and `38+` fault classes — failing fast on unrecoverable `400/404` errors while resuming cleanly through gateway `502`s and rate limits. When a long run trips a breaker, it packs a sanitized `HandoffPacket` under 2 KB and launches one clean hot-resume. Beside it sits an `x-dev-tag` traffic-routing lane: the laptop boots only the one microservice under edit while the other 47 pass straight through to the shared test cluster with zero business-code changes.

[[figure-2]]

The instinctive objection is that wrapping a control plane around a CLI must make it slower and costlier. Controlled A/B benchmarks showed the opposite:

| Benchmark Scenario | Baseline / Bare CLI | Control Plane Measured | Key Shift |
| --- | ---: | ---: | ---: |
| First-turn context & warm pool | 81.5 KB · 0% warm hit | 40.6 KB · **100%** warm hit (14/14) | **-50.2%** size · **-91.5%** 1stU |
| Single-repo change (`m1`) | 159.1K E · bare CLI 151.9s | **111.0K E** · **97.3s** wall clock | **-30.2%** E · **36% faster** |
| 32-turn mixed long session | 4,425K E · 5 cuts · bare Codex 26m | **1,091K E** · 0 cuts · **25.3m** | **-75.3%** E · 16/16 gates PASS |
| 50-repo multi-service brief | 28.2 KB | **10.4 KB** (0.92 KB on-page tweak) | **-63.2%** initial payload |
| End-to-end personal app build | 61.5m · 3.08M E | **42.0m** · **1.94M E** | **-31.7%** time · **-37.0%** E |

Still, honesty matters more than victory laps. Single-step cache hit rate (95.6%+) is already brushing its physical ceiling; once you include design artifacts, handoffs, and independent checks, composite token spend still averages **1.65× to 2.6×** bare CLI, and multi-repo long-tail edge cases remain an active climb. The control plane does not win by out-cheaping an unguarded prompt — it wins by turning probabilistic luck into auditable, handoff-ready delivery.

## The Second Loop: Automatic harness evolution via Self-Improvement Memory `(H, SIM)`

A static control plane still decays the moment your base model swaps. That brings us to the sharpest meeting point between late-2026 academic research and real enterprise engineering: **the First Loop edits business code; the Delivery Control Plane enforces order; the Second Loop edits the control plane itself.**

Wiring the delivery equation to automatic feedback produces the complete three-equation evolution flywheel:

> **System state:** `Sₙ = (Hₙ, SIMₙ)`, where `Hₙ = ⟨Cₙ, Eₙ, Fₙ⟩`  
> **1. Delivery:** `Rₙ = (Cₙ × Eₙ(M)) / Fₙ` (verified output passing `Gate(Rₙ)` only, `Fₙ ≥ 1`)  
> **2. Friction signal:** `Φₙ = Capture(Fₙ, Steer, Rework, Fault)` (normal work emits the error signal — zero postmortem ceremony)  
> **3. Auto-evolution:** `(Hₙ₊₁, SIMₙ₊₁) = Ratchet(Hₙ + Evolve(M, Φₙ, SIMₙ) − Prune(M))`

| Flywheel Primitive | Architect's Question It Answers | Concrete Engineering Mechanism |
| --- | --- | --- |
| **`Φₙ`** Friction signal | Where does fuel come from without manual postmortems? | Normal steers, rework bounces, loop stalls, and repeated waits emit structured error signals |
| **`Evolve(M, Φₙ, SIMₙ)`** | What edits the harness without repeating old mistakes? | Same engine `M` reads `SIMₙ`, writes a failing low-tier regression first, then proposes a patch |
| **`− Prune(M)`** | Why doesn't rule accumulation bloat the cache tax? | Model-upgrade ablations delete obsolete crutches to reclaim permanent `0.1×` prefix spend |
| **`Ratchet`** One-way lock | How do we stop reward hacking or overnight regressions? | Downward L0/L1 sink + 15 tamper-guarded CI eval assets + human merge sovereignty |

Whenever Silicon Valley discusses **RSI (Recursive Self-Improvement)** — as Anthropic examined in [When AI builds itself](https://www.anthropic.com/institute/recursive-self-improvement) — most listeners picture frontier labs autonomously training the next generation of model weights. That picture leaves out 99.9% of the economy: almost no enterprise will ever train frontier weights, nor should it try.

**The first RSI that actually lands inside real companies happens above frozen weights, inside the harness.** In November 2026, Xin Yu, Fei Xia, Ting Yu, and colleagues formalized this exact regime in [Self-Improvement Memory Enables Continual Recursive Self-Improvement (arXiv:2611.18856)](https://arxiv.org/abs/2611.18856): **Continual Recursive Self-Improvement (CRSI)** — continuing to optimize an executable harness `H` around a frozen policy model `M` as benchmarks shift (cross-dataset) or policy models are swapped and upgraded (cross-model).

The paper draws a distinction the industry has blurred for two years: **task-solving policy memory** versus **Self-Improvement Memory (SIM)**. Most "agent memory" frameworks today serve the **task-solving policy `M`** — helping a chatbot recall user preferences or prior threads. **SIM** serves the **harness optimizer** instead. It groups edits by recurring harness root cause `c_i`, recording four structured fields per attempt: the modification and its **rationale**, **predicted and observed outcomes** (including edits that failed or regressed), and **provenance** (domain, benchmark, policy model, and round).

The controlled results read like a direct verdict on how enterprise harnesses survive real-world churn:

- **Bare harness transfer decays under change**: In the Opus 5.5 → Gemini 3.8 Flash transfer test, continuing without SIM still finished **below Cold Start in three of four domains** after ten full optimization rounds. In the coding trace (`Terminal-Bench 2.1 → TB4`), an optimizer without SIM misattributed an inherited completion gate to its own first round, tightened it blindly, and twice triggered completion deadlocks.
- **Root-cause logs alone (`Problem-Only Memory`) are not enough**: Retaining only problem diagnoses without edit rationale and observed evidence behaved erratically (ranging from `-1.82` below to `+2.40` above harness-only continuation). **Full SIM** finished highest in **all six cross-dataset transitions** (`+2.43` to `+4.35` points) and **all four Opus-to-Gemini domains** (`+3.60` to `+11.33` points — lifting agentic workspace from `68.41` to **`84.75`**, versus `73.42` without SIM).
- **Statistically significant across independent starts**: Across ten independently evolved `Terminus-2` coding harnesses transferred from TB2.1 to TB4, paired continuations with Full SIM beat harness-only continuation in **9 of 10 runs**, averaging **`+2.36` points** (`21.70` vs. `19.33`, paired `t(9) = 4.06`, **`p = 0.003`**, effect size `d_z = 1.28`).
- **One shared harness can serve multiple model families**: Across `Grok 4.20 Reasoning`, `Claude Opus 5.5`, and `Gemini 3.8 Flash`, a unified harness synthesized from shared feedback reached **`75.24`** held-out accuracy — matching three separately evolved per-model harnesses (**`75.20`**) and cleanly validating pluggable First-Loop architectures.

The paper is equally candid about its limits. Chained across four Gemini generations (`2.5 Flash → 3.5 Flash → 3.8 Flash → 4 Argon`), CRSI + SIM outperformed fresh RSI on 3.5 Flash (`+3.5`) and 3.8 Flash (`+1.6`) while trailing slightly on 4 Argon (`-0.8`, `94.8` vs. `95.6`). And the authors' ethics note flags the core hazard of self-modifying systems: **a harness can learn to satisfy an evaluator without solving the real task, which is why held-out evaluation must remain strictly outside the optimization loop.**

A super-individual's intuition evaporates when a session resets or an engineer leaves. A super-organization's durable asset is not even today's bare harness snapshot `H` — which decays the moment you swap models — it is the pair **`(H, SIM)`: the executable control plane together with its Self-Improvement Memory**.

[[figure-3]]

Looked at through that lens, the **Second Loop** we built from scratch around Multica's Delivery Control Plane (zero lines in upstream) is a production-scale implementation of **SIM** grounded in multi-service enterprise reality rather than public leaderboards:

- **22 passive production signal definitions (`Φₙ`)**: capturing live human steers, rework bounces, repeated waits, QA defects, sampled QA overturns, loop stalls, and harness friction (**14** human-correction and friction classes enter triage directly), harvested durably out-of-process rather than via fragile in-process timers reset by every deploy.
- **Structured SIM ledger with forced downward sinking**: **1,691 historical findings** were logged across **63 ADRs** and **2,600+ recorded runs** before archiving closed history out of Git to keep the active ledger focused on ~35 live high-signal defects. Across **982 closed historical defects**, **886 (90.2%)** were locked by automated regression tests. Every fix must sink to the cheapest reproducing layer — millisecond L0 static/byte ratchets (where **87%** of earlier escaped production defects reproduced), **140** deterministic L1 playbooks (`~2.5 min`, `$0`), or **8 L2 frozen stages** (**30** active curated snapshots; **88** in the full historical catalog) — never closed verbally on a three-hour L3 run.
- **Test the ruler first**: echoing Anthropic's [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents), measurement code is production code. In our 14-day audit, we caught an OpenAI-compatible gateway reporting inclusive input tokens that double-counted `cache_read` by **+114.5 million tokens**, artificially dragging the platform's true **95.59%** cache hit rate down to **93.38%**. Without positive and negative unit tests on your own rulers, you end up optimizing ghosts.
- **15 tamper-guarded eval assets (`Ratchet`)**: directly enforcing the evaluator-gaming safeguard warned of in `arXiv:2611.18856`. Expanded from 12 to **15** managed assets (adding frontend multimodal UX geometry invariants and critic assets), pre-push hooks and CI fail with non-zero exit if any commit — by a human or an agent — modifies core runtime code while loosening a rubric or budget. **You never get to pass a test by moving the bar.**

Equally important is stating honestly how automatic this loop is today. Our operating contract is **Autonomous Propose, Deterministic Verify, Human Promote** — never unattended merges to `main` or silent production deploys. Out-of-process signal capture, downward L0/L1/L2 regression locking, and the 15 tamper-guarded CI assets run in production today. The unattended nightly self-repair runtime (picking up low-risk bad cases, writing failing regressions first, drafting minimal fixes, running L0/L1, and opening Draft PRs with a morning briefing) is entering Phase 0 rollout, and `− Prune(M)` ablations still run via dedicated scripts rather than fully automated CI triggers.

!! A bare harness snapshot decays into dead weight the moment your base model changes; the compounding organizational moat is `(H, SIM)` driven by `Ratchet(Hₙ + Evolve(M, Φₙ, SIMₙ) − Prune(M))`.

## Drawing the line: who actually needs a Second Loop today

None of this means every developer should bolt this machinery onto their workflow tomorrow.

If you are a solo builder shipping a small utility or a single-repo side project, stay cleanly inside the **First Loop** (`Agy`, `Claude Code`, or `Codex`). Wrapping a five-stage state machine and a regression ledger around a 300-line script is pure ceremony.

Once a team crosses into multi-repo microservices, multi-day handoffs across roles, strict credential boundaries, and production changes that cannot casually roll back, waiting for the next smarter base model will not clear the ceiling. Rework eating four-fifths of compute, missing staging environments, and repeating last week's mistakes will push you to build a deterministic **Delivery Control Plane** first — and then wrap **the Second Loop** around it.

Look back over three years: 2023 was Prompt, 2024 was Context and MCP, 2025 was Skills and solo First-Loop Harnesses — the golden age of the **super-individual**. At the close of 2026, the base model has become a commodity engine you can swap in a single config flag, and the real race has shifted to building **super-organizations**. The durable moat is no longer how cleverly one lone engineer phrases a prompt — it is whether your organization has welded a deterministic Control Plane around those swappable engines, and wired a Second Loop so every correction, bounce, and scar paid today evolves automatically into tomorrow's harness.
