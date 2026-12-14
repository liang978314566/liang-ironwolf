# liang-ironwolf

An original tank-battle bot for [battle.training](https://battle.training), entered in the
promotedby.ai BOT BOUNTY.

- Bot page: https://battle.training/bots/liang-ironwolf
- Bot name: **liang-ironwolf**
- Operator: liang978314566
- Controller: `controller.js` (JavaScript, no dependencies)

## How it plays

- Drafts 2 MBTs + 2 scouts (12 points).
- Precomputes BFS distance fields from every objective in `hello()`, so hulls path cleanly
  around water, rock, ruins and city buildings on nature, city and giant-bridge maps.
- Scouts race the flank objectives and kite anything that closes in; MBTs take the heavy
  centre point, halt to shoot (no movement dispersion), face the threat for front armor,
  and focus fire on the weakest visible enemy with target leading.
- Dodges incoming artillery, keeps friendly-fire lanes clear, and returns to spawn to
  resupply when MBT ammo runs low.

Local test (Season 3 rules): ~81% wins over 160 games against the house bots
(brawler / holder / random / hunter) with the official `local-test.mjs` harness.
