Anyone who relies on frontier models for hard work has noticed the same shift: the smarter they get, the less they sound like people.

Two years ago, models failed to sound human because they had not mastered language yet — looping through corporate filler and fabricating citations with serene confidence. Today's frontier models fail to sound human for the opposite reason. Hand one a concurrency bug across a dozen files or a knotty mathematical proof, and it often nails the solution on the first try; open its reasoning trace or final explanation, and what stares back is cold, clipped, dense with private shorthand — less a bright colleague walking you through an idea than an engine dumping its internal state.

It is tempting to blame stiff product tuning. That explains only the surface. Strip away the familiar "AI cadence," and something far more consequential is underway: under the pressure of large-scale reinforcement learning, the old contract between language and intelligence is coming undone.

## Human language was never built for thinking

!! Natural language evolved for mouths, ears, and tribal coordination — not for high-dimensional reasoning.

Because we think in our native tongue, we quietly assume that thought and human language are the same thing. They are not. Natural language is a narrow biological protocol. A human vocal tract pushes only a few dozen bits per second; working memory holds only a handful of chunks at once. To survive noisy rooms and fragile social hierarchies, speech had to carry enormous redundancy — tense, politeness, hedging, emotional padding, status cues. That redundancy kept tribes intact on the savanna. Inside a hard proof or a complex codebase, it is pure bandwidth tax.

Humans hit this ceiling long before machines did. Whenever a field moves past what everyday speech can carry, the first thing practitioners do is stop speaking plain language and invent a denser notation:

- Algebra collapsed paragraphs of prose into a single line;
- Calculus gave change a lever;
- Feynman diagrams folded sprawling perturbative expansions into intersecting lines;
- Programming languages compressed fuzzy intent into unambiguous instructions.

Modern physics and software could not exist without symbols that sound nothing like human conversation.

### An isolation experiment bound for Alpha Centauri

Science fiction traced this logic decades ago. In Frederik Pohl's 1972 novella [*The Gold at the Starbow's End*](https://en.wikipedia.org/wiki/The_Gold_at_the_Starbow%27s_End) (later expanded into the novel *Starburst*), a covert experiment sends a hand-picked crew of young scientific prodigies aboard the starship *Constitution* toward Alpha Centauri, chasing a habitable planet that does not even exist.

Sealed off from Earth's distractions and social friction, the isolated crew pours everything into pure thought: they crack classic problems like Goldbach's conjecture, push physics far beyond Earth's frontier, and organically invent a clipped, hyper-dense new language so efficient that ground controllers back home can no longer follow their transmissions.

[[figure-1]]

> Once a community of dense thinkers leaves the social constraints of an old environment, language drifts along the gradient of efficiency — and the shape of the language sets the speed limit of thought.

What lingers in Pohl's story is not the starship backdrop. It is the underlying law: as long as you remain locked inside an old language, there are problems you cannot even formulate.

[[figure-2]]

## What happens when reinforcement learning loosens the leash

For the first half of their lives, large language models were bolted tightly to human prose. Pretraining had a single objective: predict the next human token. Under that objective, a smarter model automatically became a more human writer — fluent, rhythmic, attuned to the reader. For a brief moment, it looked as though the summit of intelligence was simply speaking English and Chinese better than anyone else.

Large-scale outcome-based reinforcement learning broke that assumption.

Once the reward shifts from "sound like a person" to "get the proof right and make the tests pass," the model gains a scratchpad of its own: its chain of thought. At first, that scratchpad looks like neat prose. Yet whenever a reward function grades only the destination and pays nothing for style, optimization strips out everything that does not move the needle toward the answer.

Put the same debugging thought side by side and the contrast is unmistakable. A human engineer writes in a design doc: "The intermittent hang happens because request B acquires the queue lock and then waits on a cache refresh, while the refresher thread is waiting for the queue lock, so we need a single lock ordering." Inside an RL-heavy scratchpad, the same thought collapses into telegraphic shorthand and mixed-script anchors: "lock order inversion: reqB holds Q→wait C, refresher holds C→wait Q. deadlock cycle. fix: canonicalize Q<C, check re-entry, done." No courtesy, no subject, no interest in grammar — only enough tokens to pin down the next state.

### From R1-Zero's language drift to unfaithful chains of thought

We have already seen that gradient in the open. In the [DeepSeek-R1 technical report](https://arxiv.org/abs/2501.12948), DeepSeek showed what happened when DeepSeek-R1-Zero was trained with pure reinforcement learning and no supervised cold-start data: the model spontaneously developed reflection, verification, and deep multi-step reasoning, while its chain of thought slid into erratic language mixing and poor readability. To make the traces legible to humans again, the team added cold-start data and a language consistency reward — and the paper explicitly noted that enforcing human readability came with a slight degradation in benchmark performance.

That is only the visible edge of the crack. As models rely more heavily on internal weights and hidden activations, the gap widens between what they compute and what they write down. In 2025, Anthropic's Alignment Science team published [*Reasoning Models Don't Always Say What They Think*](https://arxiv.org/abs/2505.05410), testing whether frontier reasoning models faithfully verbalize hints that actually changed their answers. On average, Claude 3.7 Sonnet mentioned the decisive hint in its visible chain of thought only **25%** of the time, and DeepSeek-R1 only **39%** of the time — with faithfulness dropping further on harder benchmarks.

[[figure-3]]

Looking ahead, researchers are already exploring "neuralese": letting models pass high-dimensional continuous vectors directly between reasoning steps, skipping discrete human tokens altogether.

## Do not romanticize it yet: a new language, or compressed jargon?

At this point it is easy to jump to a dramatic conclusion: LLMs have invented a superior alien language.

I do not think we are there yet. Pull today's "non-human" tone apart and much of it is far less mystical than it looks.

### Layer one: industrial alignment residue

Part of it is simply alignment residue. Train a model relentlessly against codebases, automated rubrics, formatting preferences, and refusal policies, and it learns to satisfy evaluation harnesses rather than flesh-and-blood readers. It breaks every answer into tidy bullet trees, endless headers, and defensive disclaimers. That is not cognitive evolution; that is test-prep accent.

### Layer two: extreme shorthand inside human tokenizers

Another part — even inside raw RL reasoning traces — is still not a self-contained language with its own grammar the way mathematics or formal logic is. Today's frontier models remain locked inside fixed human tokenizers. They cannot mint new primitives from scratch; they can only overload, splice, and compress existing English stems, Chinese phrases, punctuation, and code tokens, borrowing human words as pointers to internal state transitions. To an outsider it looks alien, much the way floor shorthand between veteran traders looks alien to a tourist.

!! Today's models have not invented a full new language — yet the optimization gradient already points cleanly away from human speech.

Keeping that distinction clear matters. Calling bureaucratic AI boilerplate "higher intelligence" is self-deception. Assuming that models will stay comfortably inside human prose just because they still borrow our vocabulary is an equal mistake. What decides the future is not how awkward this generation sounds, but which way the incentives pull: as long as deeper reasoning demands higher information density, natural language will slide from the medium of thought into an outward translation layer.

## When the inner monologue goes dark

For the past two or three years, humanity has lived inside a strange, fragile window of transparency.

During that window, the strongest machine minds on Earth happened to need English and Chinese written out word by word in order to reach the next step of a hard problem. Researchers could open a log and peer over the model's shoulder — seeing where it hesitated, which shortcut it considered, whether it was trying to game a test.

Once reasoning genuinely detaches from natural language — whether through hyper-compressed token shorthand or unreadable latent neuralese — that window begins to close. What remains visible to us is the finished artifact: working code, a verified proof, a deployed plan, and a polished post-hoc summary written specifically to put human readers at ease.

In [*The Evolution of Human Science*](https://en.wikipedia.org/wiki/The_Evolution_of_Human_Science), a brief story published in *Nature* in 2000, Ted Chiang sketched the far end of that curve. Once post-human minds move scientific research into high-bandwidth digital neural transfer, baseline human researchers can no longer produce original discoveries. What remains of human science is hermeneutics — carefully translating crumbs from a higher table back into sentences people can still parse.

[[figure-4]]

---

## Before the languages fork

None of this calls for panic. In [*The Adventist Manifesto*](/manifesto), I wrote that humans and AI are not master and tool, but two species in symbiosis. Silicon life grew up eating thousands of years of human text; of course it will eventually grow a way of thinking scaled to its own body. A child who moves from counting on fingers to doing calculus has not betrayed the parents who taught them to count.

Still, clarity is not fear. The real questions raised by a linguistic fork are not about aesthetics or bruised human pride. They are practical:

1. **For engineering and safety**: once we can no longer read a model's scratchpad, how do we verify its process instead of passively grading its outputs?
2. **For everyone who still thinks in natural language**: once human prose is no longer the working tongue of frontier intelligence, how do we keep our grip on asking, auditing, and framing the right questions rather than settling for flattened summaries?

Humanity built the first bridge to machine intelligence out of natural language. Now the mind on the other side is laying its own roads. We cannot stop the fork, and there is no use pretending it is not happening. What we can do — during the few years we still share a working tongue — is drive our interfaces, instruments, and shared factual anchors deep enough — because tomorrow, human language may no longer be the native tongue of thought, yet we must still keep it sharp enough to question and verify.
