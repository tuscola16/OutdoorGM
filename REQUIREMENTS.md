# Outdoor GM — Requirements

What the app must let people **do**, stated as capabilities rather than screens. This is the
union of what is built today and everything outstanding in [ROADMAP.md](ROADMAP.md); it is
the "what and why", while the roadmap holds the "when" and
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md) holds the "how".

Where a requirement exists because a real game went wrong, that is said plainly — most of the
sharper ones come from the Stonedam field tests (2026-09-05 and 2026-09-06) and the event
planning workbook that surrounded them.

### Actors

| Actor | Who they are |
| --- | --- |
| **Account holder** | Anyone signed in, in or out of a game. |
| **Player** | A tribute in a game — carries a phone, is tracked, can die. |
| **Game Master (GM)** | Runs the game. Sees everything, decides everything. |
| **Crew** | Helps run the game without playing it. *Not yet modelled — see §15.* |
| **Spectator** | An eliminated player who is still present and watching. |

### Status

| | |
| --- | --- |
| ✅ | Built and has run in a real game |
| 🚧 | Written but **not deployed and never run** — the Tier 12 batch, plus the #103 work in flight |
| 📋 | Planned, with a roadmap number |
| ⏸ | Deferred until a public launch |

---

## 1. Accounts and identity

- ✅ As an account holder, I need to create an account with an email and password, and reset
  the password when I forget it.
- ✅ As an account holder, I need to set the display name other people in a game see, and
  change it later.
- ✅ As an account holder, I need to delete my account and have my data removed — including
  being cleanly withdrawn from any game I am in rather than left as a ghost row.
- ✅ As the **only** GM of a running game, I need my account deletion not to strand everyone:
  the game must either hand GM control to the longest-tenured player or end.
- ✅ As an account holder, I need to see every game I belong to, in either role, and hide a
  finished one from my own list without affecting anyone else's.

## 2. Games: creating, joining, leaving

- ✅ As a GM, I need to create a game and receive two secret codes — one for players, one for
  co-GMs — that are unguessable and unique among active games.
- ✅ As a player, I need to join a game by entering a code and naming myself.
- ✅ As an account holder, I need codes to stay secret: nobody outside a game may look it up by
  code, and no client may enumerate games.
- 🚧 As a player, I need to join by scanning a QR code held up by the GM, rather than typing a
  code in the dark.
- ✅ As a player, I need to be told the difference between "that game hasn't opened yet" and
  "that game already started" when a code doesn't let me in.
- ✅ As a GM, I need late joins to be locked once play begins, so the roster can't change under
  a running game.
- ✅ As a GM, I need to copy a previous game — its arena, checkpoints and behaviour — as the
  starting point for the next one, without carrying over the players.

## 3. Preparing the arena

- ✅ As a GM, I need to define the play boundary, as a rectangle or as a drawn polygon.
- ✅ As a GM, I need to place checkpoints with a name, a location, a detection radius and an
  icon, and to control whether players can see each one.
- ✅ As a GM, I need to import checkpoints in bulk from a route I planned elsewhere (GPX
  waypoints from Gaia, Garmin, CalTopo), rather than clicking twenty-five pins by hand.
- 📋 As a GM, I need to import and export checkpoints as a spreadsheet, so the location list I
  keep in a planning workbook and the one in the app are the same list. *(#103)*
- ✅ As a GM, I need to be warned when I place a checkpoint outside the play boundary, because
  the geofence can never fire it.
- ✅ As a GM, I need to overlay my own arena map image, georeferenced onto the real map, when
  the terrain matters more than the basemap.
- ✅ As a GM, I need to write the rules of my game and have every player see them before play.
- 📋 As a GM, I need those rules to be **numbered and sectioned**, and to survive into next
  year's game as an editable copy rather than a retype. *(#111)*
- 📋 As a GM, I need to see who has actually read the rules. *(#111)*
- 📋 As a player, I need to consult the rules **during** play, not only in a one-time
  briefing. Stonedam ran on 38 rules that lived entirely in a spreadsheet; the app's rules
  field was empty. *(#111)*

## 4. Preparing a game: planning and bulk authoring

The app runs a game well and plans one badly. Everything in this section exists because the
2026 event was planned in a fourteen-tab spreadsheet that the app could not read.

- 🚧 As a GM, I need to author checkpoint behaviour in a spreadsheet and import it, instead of
  typing thirty-four entries into a form the night before. *(#103)*
- 🚧 As a GM, I need an import to show me exactly what it will change before it changes
  anything, and to refuse the whole file rather than apply half of it. *(#103)*
- 🚧 As a GM, I need to re-import an edited sheet without duplicating everything I imported
  last time, and without touching entries I authored by hand. *(#103)*
- 🚧 As a GM, I need to export a finished game's behaviour so it becomes the starting point for
  the next one. *(#103)*
- 📋 As a GM, I need to apply one behaviour template across many checkpoints at once. Twelve of
  Stonedam's thirty-four entries were the same entry twelve times, and hand-copying them
  produced three different fallback behaviours and one silent no-op. *(#107)*
- 📋 As a GM, I need to hand out per-player starting and mid-game gear in bulk from the list I
  already keep, rather than authoring roughly twenty-four targeted entries by hand — which is
  why Stonedam fell back to "message the GM to arrange delivery". *(#108)*
- 📋 As a GM, I need to assign players to districts in bulk, or at random, rather than editing
  twelve people one at a time. Not one Stonedam member ended up with a district, so the
  same-district rule the game was designed around never ran. *(#116)*
- 📋 As a GM preparing the field, I need to walk to each site, confirm it is placed, record
  what is physically there, and capture the coordinate I am actually standing on. *(#110)*

## 5. Running a game

- ✅ As a GM, I need a game to move through clear phases — setup, lobby, play, results — and to
  advance it myself rather than have it happen on a clock.
- ✅ As a GM, I need to open a game to players before starting it, so people can join and read
  the rules while we wait.
- ✅ As a GM, I need to be stopped from starting a game that is obviously not ready, and warned
  about the things that are merely suspicious.
- ✅ As a GM, I need to reopen a finished game if I ended it by mistake, and to revive a player
  eliminated in error.
- ✅ As a GM, I need certain settings — especially the ration interval — to freeze once play
  starts, so the ground rules can't shift under the players.
- ✅ As a GM, I need to run a full practice game the night before that cleans itself up
  afterwards, so the first time anything runs is not the real event.
- 🚧 As a GM, I need a phase between "we have a winner" and "the game is closed", so gear can
  be recovered while tracking is still running.
- 🚧 As a GM, I need everyone to be able to help tick off recovered drops during that phase,
  not just me.
- ✅ As a GM, I need to end the game and be told first if anyone is still unaccounted for.

## 6. Playing: location and the arena

- ✅ As a player, I need my location shared with the GM continuously while I play, including
  when my phone is in my pocket, locked, or the app is backgrounded.
- ✅ As a player, I need to see my own position on a map, and nobody else's.
- ✅ As a player, I need to see the boundary of the play area.
- ✅ As a player, I need to know how much time is left.
- ✅ As a GM, I need to see every player's live position on one map.
- ✅ As a GM, I need to be told when a player leaves the play area.
- ✅ As a GM, I need to tell "stopped moving" apart from "stopped reporting" — a player whose
  phone has died looks identical to one lying in ambush otherwise.
- ✅ As a GM, I need to see which players are low on battery before it becomes a safety problem.
- ✅ As a player, I need the app not to drain my battery over a three-hour game.
- ✅ As a player, I need my position not to jump around the map when my screen locks. *(#82)*
- 📋 As a GM, I need arrivals to be accurate enough to trust: not missing real crossings, not
  inventing ones from GPS drift. *(#100 — built; the field measurements are outstanding)*

## 7. The survival loop: rations

- ✅ As a player, I need to prove I ate during each interval by photographing a numbered ration
  card with my camera — not by picking an old photo from my library.
- ✅ As a player, I need to know how long is left in the current window and be reminded when a
  new one opens, even if my phone is locked.
- ✅ As a player, I need my submission to go through even if I have no signal at that moment.
- ✅ As a GM, I need to review each photo and mark it valid or rejected.
- ✅ As a GM, I need to see at a glance who has not eaten this window.
- ✅ As a GM, I need to be told when a card number has already been used by someone else.
- ✅ As a GM, I need to choose whether missing a window eliminates a player automatically or
  waits for my confirmation.
- 📋 As a GM, I need a hazard to be able to change what a player owes this window — "eat two
  rations or die of dehydration" — and have the app hold them to it. *(#104)*

## 8. Physical items and the card economy

Everything in this section is currently a spreadsheet and a WhatsApp thread.

- 📋 As a GM, I need to register every numbered card I put into the game — rations, vouchers,
  medkits, trap kits — with what it is and who or where it started. The numbers players
  submitted at Stonedam matched the planning workbook exactly, checked by eye. *(#105)*
- 📋 As a GM, I need a submitted card number that was never printed, or that belongs to someone
  else, flagged for me rather than caught by eye against a sheet. *(#105)*
- 📋 As a GM, I need to know how many cards are still in circulation against how many players
  are still alive, so I can tell mid-game whether the supply plan is holding. *(#105)*
- 📋 As a player, I need to spend a physical item by photographing it and having a GM approve
  it — the same loop as a ration, for any kind of card. *(#106)*
- 📋 As a player, I need to cancel a hazard with a medkit **in the app**. Stonedam's traps told
  players a medkit would save them; the app had no such thing, so it ran over text message.
  *(#106)*
- 🚧 As a player, I need to arm a trap I found by standing where I want it and entering the
  code on the card.
- 🚧 As a player arming a trap, I need to name the people it must **not** catch, so warning an
  ally out of band means something.
- 🚧 As a player, I need a trap kit to be single-use, and its code to be impossible to guess or
  enumerate.
- 🚧 As a GM, I need the codes printed on physical cards to be generated by the app and only
  ever leave it for printing — never typed into a shared spreadsheet. *(#103)*

## 9. Checkpoints, events, hazards and traps

- ✅ As a GM, I need reaching a place to *do* something — help the player, hurt them, tell them
  something, or quietly tell only me.
- ✅ As a GM, I need several different things attached to one place, with a clear rule for
  which one wins.
- ✅ As a GM, I need an effect that depends on **who arrives in what order** — the third person
  to reach the swamp gets something the first two did not.
- ✅ As a GM, I need an effect that only exists during a window of the game.
- ✅ As a GM, I need an effect I fire by hand, at a moment of my choosing, at people I pick.
- 🚧 As a GM, I need an effect aimed at specific players, and to author it before those players
  have joined without it firing for the whole field in the meantime.
- ✅ As a GM, I need firing an effect to be able to reveal that place on the players' map, and
  to choose who sees it.
- ✅ As a GM, I need a trap withheld when two tributes from the same district arrive together,
  and to be told that is why.
- ✅ As a GM, I need a place to stop re-firing at the same person every few seconds.
- 🚧 As a player, I need a newly revealed drop to look new, so I can tell it from one I have
  already seen.
- ✅ As a player, I need never to see what a checkpoint *does* before I reach it — only that it
  exists, once it has been revealed to me.
- 🚧 As a GM on a phone, I need to read and filter the runbook, not only on a laptop.
- 📋 As a GM, I need an announcement meant for everyone at a set time to fire **once, at that
  time**. Authored on a checkpoint it fires once per player who walks past: at Stonedam that
  sent one voucher announcement three times and a gear-drop reveal twenty minutes late.
  *(#101 — the authoring guard is built, the server fix is not)*

## 10. Obligations and consequences

- 📋 As a GM, I need a hazard to be able to impose a deadline — "reach the top of the dam within
  ten minutes or you are eliminated" — and have the app track whether it was met, rather than
  me remembering that I told someone something at 13:49. *(#104)*
- 📋 As a player under such an order, I need to see the clock running and what I have to do.
  *(#104)*
- 📋 As a GM, I need to see who is currently on a clock. *(#104)*
- 📋 As a GM, I need an expired obligation raised to me rather than silently killing someone.
  *(#104)*

## 11. Communication

- ✅ As a GM, I need to send an announcement to every player.
- ✅ As a GM, I need to send a message to one player.
- ✅ As a GM, I need to message my co-GMs without the players seeing it.
- ✅ As a GM, I need announcements to reach a player whose phone is in their pocket.
- ✅ As a player, I need to read everything the GM has sent me, and dismiss what I have dealt
  with.
- ✅ As a GM, I need to schedule announcements, site openings and drop reveals ahead of time and
  have them fire on their own while I am walking around the woods.
- ✅ As a GM, I need the living-player count broadcast automatically at intervals.
- 📋 As a GM, I need that count to follow the **deaths** rather than a fixed clock. Stonedam's
  fired twice in eighty-seven minutes while eleven deaths happened, and I ended up typing a
  correction by hand. *(#113)*
- 🚧 As a GM, I need to mute the notification types I don't want, per device.
- 📋 As a player, I need urgent messages to reach me **without a sound that gives away my
  position**. The rules currently ask players to solve this themselves. *(#114)*
- ✅ As a GM, I need my phone to buzz only when a crossing actually **trips** something, and
  to read the plain “reached a checkpoint” arrivals in a feed instead. Before this the GM’s
  phone buzzed for every crossing by every player. *(#83)*
- ✅ As a GM, I need alerts by SMS as well as push, when I have configured it.

## 12. Safety

- ✅ As a player, I need to call for help at any moment, and have that reach the GM with my
  location.
- 🚧 As a player, I need that to keep working after I have been eliminated — being out of the
  game does not mean being off the island.
- ✅ As a GM, I need an emergency call to be impossible to miss, to persist until I acknowledge
  it, and to page me by SMS.
- ✅ As a GM, I need to see exactly where someone calling for help is.
- ✅ As a GM, I need to be told when a player leaves the play area.

## 13. Elimination, spectating and winning

- ✅ As a player, I need to report my own death honestly and immediately.
- ✅ As a GM, I need to eliminate a player myself.
- ✅ As everyone, I need a death announced to the field with the count of who remains.
- 🚧 As a player who just died, I need to be told unambiguously that I am out, whatever killed
  me.
- 🚧 As a player who died, I need to watch the rest of the game on a map, after a delay long
  enough that I cannot betray where I just came from.
- 📋 As a GM, I need to grant that without handing someone the entire GM console. At Stonedam
  nine of twelve tributes were promoted to GM after dying, because that was the only control
  available. *(#102)*
- 📋 As a GM, I need to know **who killed whom**, so the standings mean something. *(#115)*
- 📋 As a GM, I need to know what a dead player left behind and where, so crew can retrieve it —
  which is the reason the rules already tell players to drop their bag. *(#115)*
- ✅ As everyone, I need the last surviving player recognised as the winner automatically.
- 🚧 As a player, I need to see the roster during play and the standings afterwards.
- 🚧 As a player, I need my run recorded even if my role changes afterwards.

## 14. After the game

- ✅ As a player, I need to see how long I survived.
- ✅ As a GM, I need to see everyone's times.
- ✅ As a GM, I need to attach the photo album and video afterwards, and have everyone told it
  is up.
- 🚧 As a GM, I need to delete a finished game, with a window to undo it.
- 📋 As a GM, I need a record of **what actually happened versus what I planned** — deaths per
  window, arrivals per site, which authored effects never fired at all, planned against actual
  on every scheduled action. Stonedam ran eighty-seven minutes of a planned two hundred and
  ten, and nothing in the app can say which parts never happened. *(#112)*
- ✅ As a GM, I need a game's evidence retained when I asked for it to be recorded, and cleaned
  up when I did not.

## 15. Crew and delegation

- 📋 As a GM, I need people who help run the game without playing it — running a voucher site,
  pre-setting the field — to have their own place in the game rather than a full GM login.
  *(#109)*
- 📋 As crew, I need to see only the tasks assigned to me. The 2026 event solved this with a
  separate spreadsheet tab per helper. *(#109)*
- 📋 As crew, I need to mark a task done, so the GM knows the physical thing actually happened
  rather than just that the app fired a reminder. *(#109)*

## 16. Reliability and device behaviour

- ✅ As a player, I need the app to keep tracking when Android's battery optimiser would
  otherwise put it to sleep, and to be told plainly how to allow that.
- ✅ As a player, I need my writes to queue and go through when signal returns.
- ✅ As a player, I need a bad GPS fix to be ignored rather than teleporting me across the map.
- ✅ As a player sharing a phone or reinstalling, I need not to receive somebody else's
  notifications.
- ✅ As a GM, I need arrivals recorded exactly once, even when the same crossing is reported
  twice.
- 📋 As the team, we need to know how long players actually go without a usable fix, and to
  derive the walking constants from a real recorded game rather than from convention.
  *(#82, #100)*
- 📋 As the team, we need to decide whether game logic belongs on the server rather than split
  across two app shells. *(#86 — a research spike, not a feature)*

## 17. Privacy, security and data lifecycle

- ✅ As a player, I need my location visible to the GMs of my game and to nobody else.
- ✅ As a player, I need my meal photos readable only by me and the GMs, and deleted when the
  game ends.
- ✅ As a player, I need never to be able to see another player's position, the runbook, or the
  member list.
- ✅ As a GM, I need roles and elimination state to be server-controlled — a player must not be
  able to promote themselves, un-eliminate themselves, or backdate their own death.
- ✅ As a GM, I need game codes readable only by members.
- ✅ As the operator, I need rate limiting on join attempts.
- ⏸ As the operator, before any public launch I need app attestation enforced. *(#46)*
- ⏸ As the operator, before any public launch I need the shipped Maps keys locked to the app.
  *(#47)*

---

## Deliberately not requirements

Recording decisions that were considered and rejected, so they are not re-proposed:

- **Players seeing each other on a map.** The game is hidden information. Only the GM sees the
  field.
- **Player-authored text reaching another player.** A player can aim an effect but never write
  one, which is what keeps the no-communication rule intact.
- **Per-GM ownership of a subset of players.** Considered and dropped — the GM team works from
  a shared view. *(#57)*
- **Automatic enforcement of unique ration cards beyond a duplicate check.** The GM rejects
  dupes by judgement; the app flags, it does not adjudicate.
- **Tracking who is holding which item.** Cards change hands when players die and bags are
  looted; only the initial distribution is recorded. *(#105)*
- **A prize-pool and expense ledger.** Stays in a spreadsheet.
