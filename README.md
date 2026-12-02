# Chemistry 101 Jeopardy (Firebase + GitHub Pages)

Three screens:

| Screen | File | Used on |
|---|---|---|
| **Student** (join + buzzer + final wager) | `student.html` (the plain site address also forwards here) | phones |
| **Teacher** (board, scoring, timer, Daily Double, Final) | `teacher.html` | your phone/tablet/laptop |
| **Display** (board, question + timer, splash screens) | `display.html` | the projector computer |

No build step. Plain HTML/JS. The back end is Firebase Realtime Database, which is free on the Spark plan.

---

## 1. Firebase setup (one time, ~10 min)

1. Go to <https://console.firebase.google.com>, then **Add project** (Google Analytics is not needed).
2. **Add a web app**: click the `</>` icon, give it any nickname, and skip Hosting. Copy the `firebaseConfig` values into **`js/firebase-config.js`**.
   *Make sure it includes `databaseURL`. If it doesn't, finish step 3 first, then copy the URL shown at the top of the Realtime Database page.*
3. **Build → Realtime Database → Create database**: pick a location and choose **Start in locked mode**.
   - Open the **Rules** tab, paste the entire contents of **`database.rules.json`**, and click **Publish**.
4. **Build → Authentication → Get started**:
   - **Sign-in method** tab: enable **Anonymous** and **Email/Password**.
   - **Users** tab: **Add user** with *your* email and a password. This is your teacher login.

> The `apiKey` in firebase-config.js is not a secret. Firebase web keys are meant to be public. The **database rules** are what protect the game: only the teacher account can change scores, the board, or the timer, and students can only buzz, join a team, and enter their own team's wager and answer.

## 2. GitHub Pages setup

1. Create a GitHub repository (for example `chem-jeopardy`) and upload **all files and folders** from this project.
2. Go to **Settings → Pages → Build and deployment**, then **Deploy from a branch**, branch `main`, folder `/ (root)`, and click **Save**.
   After a minute, the site will be at `https://YOUR-USERNAME.github.io/chem-jeopardy/`.
3. Back in Firebase: **Authentication → Settings → Authorized domains → Add domain** → `YOUR-USERNAME.github.io`
4. **Make yourself the teacher (admin):** open `…/teacher.html` and sign in. The page shows your **UID**.
   In Firebase **Realtime Database → Data**, hover over the root, click **+**, and add:
   - key `admins`, then under it a key with **your UID** and the value `true` (a boolean, not text).

   Reload teacher.html and you're in.

## 3. Questions & images (kept private)

`questions.js` in the repository is a **blank template** and is public. **Don't put your real questions there.**

Instead, keep a private folder on your computer:

```
my-final-review/
├─ questions.js        ← a copy of the template, filled in
└─ images/
   ├─ flask.png
   └─ titration-curve.jpg
```

In `questions.js`, point to pictures like `img: "images/flask.png"`. Use `aImg` for a picture shown with the answer.
You can use simple HTML for chemistry, such as `H<sub>2</sub>O`, `Fe<sup>3+</sup>`, `&rarr;`, and `<br>`.
Add `time: 60` to any clue to give it a longer timer.

**On game day**, open teacher.html. Under **Questions & images**, either:
- drag the whole folder in,
- **Choose folder**,
- **Choose files** (select questions.js and all images together), or
- upload a **.zip** of the folder.

The teacher screen:
- reports how many clues are filled in and lists any images it couldn't find,
- shrinks images to a projector-friendly size (max 1600×1200, white background for transparent PNGs),
- remembers the upload in that browser, so reloading doesn't require uploading again (use **Change questions / images** to switch).

A clue's text and picture are sent to the display **only when you press "Show question on display"**, and the answer only when it's revealed. Students can't read ahead.

Image tips: PNG or JPG about 1200–1600 px wide. Tiny images look blurry when enlarged on the projector.

## 4. Running a game

**Before class**
- Projector: open `display.html`. Double-click it (or press F11) for full screen. There are no sounds.
- Teacher: open `teacher.html` and upload your questions.
- Students: open `…/student.html` (or the plain site address) on their phones, enter a name, then **create a team**, **join a team**, or stay in **Team IDK** (the default).
  Students can't change their name or team themselves once they've joined.
- **Practice buzzing:** while the lobby is showing, tap **Open practice buzzers**. Phones turn green, and the first student to buzz shows on the projector and your screen. Tap **Practice again** to reset, as many times as you like. Early presses get the same 1-second lockout as in the game. **Start game** closes practice. You can move or remove players, rename or delete teams, and add teams from **Teams & players**.

**Normal clue**
1. A student calls out a topic and value. Tap it in the list. **Preview**: only you see the question and answer; the display still shows the board, with that square flashing.
2. **Show question on display** and read it aloud. Buzzers stay **closed** while you read.
3. When you're done reading, tap **Done reading: OPEN BUZZERS**. The projector gets a green border with "BUZZ NOW!", students' phones turn **green**, and the timer starts.
   **Early buzz penalty:** a student who presses before the buzzers open is locked out for **1 second** (the button turns orange). Each extra early press restarts the second.
4. **The first buzz answers alone** (their phone says "no help from your team").
   - **✓ Correct** adds the points, makes that team the picking team, and shows the answer.
   - **✗ Wrong** deducts the points, locks that team out, and reopens the buzzers for the **other teams** (steal round). A team that steals **may confer**.
   - If every other team is wrong, or you press **"No steal → open to everyone"**, the buzzers reopen for **everyone**, including teams that already missed. Any team may buzz and confer. A wrong answer loses points again and locks that team; the rest can keep buzzing.
   - **Nobody knows → end** closes the question with no change.
5. **⬅ Back to board** marks the square as played.

**Daily Double** (1 random square in round 1, 2 in round 2, in different topics)
- The preview shows ★ DAILY DOUBLE ★ to you only. Press **Show DAILY DOUBLE on display** for the splash screen.
- Pick the team, then enter their wager. The maximum is their score or the round's top value, whichever is higher; the **True Daily Double** button fills in that maximum.
- **Lock wager & show question**, then mark ✓ or ✗ for ± the wager.

**Rounds:** use **Start Double Jeopardy** (values doubled; the lowest-scoring team picks first), then **Final Jeopardy**.

**Final Jeopardy**
1. The display shows the category, and phones switch to the **wager screen**. Anyone on a team can set the team wager (0 up to the team's score. A team **below $0** may wager up to the *absolute value* of its score, e.g. −$400 → up to $400, so a right answer can bring it back to $0. A team at exactly $0 wagers $0 but can still answer).
2. **Lock wagers & show final question.** Phones switch to a team **answer box**.
3. **Stop and reveal.** For each team (lowest score first): **📺 Reveal** their answer on the display, then **✓** or **✗** to add or subtract their wager.
4. **🏆 Show final scores.**

**Anytime**
- The **timer** has start/pause, presets, +10s, and reset, and shows on the display as a bar.
- **Points**: quick ± buttons for the clue value or wager, a custom amount, and **↶ Undo last change**.
- **Settings**: question, answer, Daily Double, and Final timers; auto-start timer; wrong answers lose points; auto-show answer.
- **New game (keep teams)** resets scores and the board and picks new Daily Doubles. **Full reset** removes all players.

## 5. Students losing connection / screens sleeping

- Each phone keeps its sign-in, so **reloading or reopening the page puts the student straight back on their buzzer** with the same team.
- The buzzer page asks the phone to **keep the screen awake** (supported in most current phone browsers).
- If the connection drops, a **"Reconnecting…" banner** appears and the buzzer is disabled until it's back, so a late buzz can't sneak in. Firebase reconnects automatically.
- If a student switches phones or uses a private tab, they just type **the same name**. They'll see "Welcome back! You'll rejoin <team>." Afterwards, use **Remove offline duplicates** on the teacher screen to clear the old entry.
- Green and grey dots on the teacher screen show who is online.

## Files

```
student.html        student screen
index.html          just forwards to student.html (so the short site address works)
teacher.html        teacher screen
display.html        projector screen
questions.js        BLANK template (public; also the fallback "Use questions.js from the website")
images/             optional public images for the fallback file
css/style.css
js/firebase-config.js   ← paste your Firebase config here
js/common.js  js/student.js  js/teacher.js  js/display.js
database.rules.json ← paste into Firebase → Realtime Database → Rules
```
