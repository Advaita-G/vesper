# Vesper website: morning report and dashboard

## Files
- prototypes/index.html
- prototypes/report.html
- prototypes/report.css
- prototypes/report.js
- src/web/public/index.html
- src/web/public/app.css
- src/web/public/app.js

## Brief
Who: a student or early developer at breakfast, on a laptop or phone, who let agents work overnight.
Success: they laugh, understand the night in five seconds, then open a finalist and approve or change it.
Focal visual: a desk seen from above, covered by one real letter for each rejected company, with the finalists in window light.
Screens: start (resume upload), questions one at a time, facts to confirm, dashboard with the live night crew, application page with approve, morning report.

## Reaction
A person wakes up, laughs at the headline, sees real letters in the window light and wants to pick one up.

## Owner picture
Proposed in chat on 2026-12-22 as defaults. The owner answered by asking for the whole website and changed none of them. This is not a recorded approval of the look.
- Feeling: calm, funny, expensive
- Color and light: deep blue morning, one warm light from a window
- Picture: a desk with real letters, one open
- Headline: You rejected 41 companies.
- Should feel like: opal.so, with its own look

## Target
- https://linear.app for the working screens: list beside a detail view, quiet controls, color only for status
- https://superhuman.com for reading and deciding on one message at a time
- https://www.opal.so for the first picture: one light, one headline, very few parts
Skip: Opal's badge row and rating strip, Linear's small gray text and property column, any grid of boxes

## Target spec
Target: ~/Claude/design-references/studio-2026-12-16/opal-1322.png
- Headline: about 84 px high type, 90 px line step, bold, two lines
- Headline color: white, 255 255 255
- Background: near black, 5 to 12 per channel at the edges, one light in the middle third
- Sub line: about 19 px with a 29 px line step, two lines, light gray
- Main control: white button 46 to 51 px high with dark 17 px text
- Spacing: 40 px from headline to sub line, 32 px from sub line to buttons
- Navigation: 17 px text in a bar 64 px high

## Skills
emil-design-eng, apple-design; break-ui before showing

## Viewports
375 and 1322 first, then 768 and 1728

## Library
New: letter (paper sheet that lifts to the front, reads and goes back to the same place)
New: decision bar (approve, change, reject with undo)

## Galleries
- https://affectui.com/ Decision Inbox: open decisions with two quick answers; an answered one confirms and folds away
- https://base-ui.com/react/components/dialog for moving focus into an opened letter and back to where it was
Took: two answers in reach of each application, a clear confirmation, then the decided one folds away; focus returns to the letter that was picked up

## Studio sheet
Ideas: every letter on the desk is one real rejected company | one huge open letter that the page scrolls through | a window with letters sliding under it all night
Plan: 41 letters in blue shade and 3 in warm light under one headline | pick up any letter to read the joke and its real source line | finalists open as working applications and the phone crops to the three lit letters
Art direction: the pile is the number, so the picture is the result of the night | the same paper carries each application, question and apology | it fails if letters read as cards or the light reads as a flat gradient
Exploration: headline over a full desk with three lit letters | headline left with the pile entering from the right | one lit letter in front of a deep pile
Preserve: new project with no earlier screens, so only the owner picture above is kept
Design read: a funny personal letter on a calm morning, not a tool that watches a bot
Reference: Opal for one light and one headline; Linear Inbox for the application screen
Rejection: Shade shadow room, dark with floating code and one spotlight, called super bones; here the scene holds real readable objects
Identity: paper, deep blue shade and window light; the name set in plain bold type
Motion: letters settle once on first open, then a letter lifts when picked; nothing loops
Background: a dark blue desk with fine grain, drawn in code
Type: Hanken Grotesk for everything, bold headline with tight spacing, letters in the same family
Color: deep blue, warm paper, one amber light; green and red only for a check result
Components: letter, question field, fact row, crew line, decision bar
Layout: left text edge shared by the name, headline, sub line and button; the pile runs off the top and right
States: no finalists, no rejections, night still running, night stopped early, question waiting, sent, unsure
Signature detail: each rejection quotes the real line of the job post that caused it
Portfolio: like the portfolio, one rich picture and one light carry the page, but indoors on a desk with no horizon, stars or aurora
Source study: https://github.com/emilkowalski/vaul constants (0.5 s curve, 0.25 close distance, 0.4 speed) set how a lifted letter closes when dragged down
UX check: the first action is to read the finalists; every letter is a button with a name, Escape puts it back and focus returns to it

## Rough check
Screen: prototypes/report.html

## Blind pick
Grid of three versions, the live portfolio (captured 2026-12-22) and Opal. Reviewers saw only the grid.
Claude: E (one lit letter), C (Opal), D (version b), B (version a), A (portfolio). D has the same strong idea and readable letters, but the right edge crops Modal.
Codex: C (Opal), D (version b), B (version a), A (portfolio), E (one lit letter). D is the strongest Vesper design, with convincing depth.
Choice: version b, the only one near the top for both. Fixed after the test: Modal moved in from the edge.
design-lint: PASS at 1322 and 375 on 2026-12-22 (after the letters in the pile stopped being buttons)

## Not checked yet
Full direction review, opening, after and context captures, and the owner's reaction. Only the first screen exists.
