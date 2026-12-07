# IPL Auction Simulator

A real-time, room-based IPL-style auction game. The Express service is authoritative for bids and auction state; MongoDB persists accounts and room data. Guest identities are temporary and do not have friends or durable account profiles.

## Requirements and defaults

- CSV headers: `name,role,status,basePrice,capStatus`; `status` is `Indian` or `Overseas`, `capStatus` is `Capped` or `Uncapped`, and prices/purse/bids are integer lakhs. Older CSVs without `capStatus` import into an Unclassified set after the capped and uncapped sets.
- New rooms start with a 12,000 lakh (₹120 crore) purse and a 10-second bidding clock. The editable default bid ladder is 5 lakh below 1 crore, 10 lakh from 1–2 crore, 20 lakh from 2–5 crore, and 25 lakh above 5 crore. This is a simulation setting inspired by IPL-style auction increments, not an official rulebook.
- Teams may choose an IPL franchise identity or a custom name. Duplicate names are blocked case-insensitively unless the host enables them.
- Tournament prompt options: round-robin, single-elimination, double-elimination; Impact Player is off by default. The prompt is for an external AI; the app does not simulate matches.

## Local setup

1. Install Node.js 20.19 or newer and create a MongoDB Atlas database.
2. Copy `.env.example` to `.env` in the repository root and fill in:
   - `MONGODB_URI`: Atlas → **Connect** → **Drivers** → copy the connection string, replace `<username>`, `<password>`, `<cluster>`, and `<database>`. URL-encode special characters in the database password.
   - `JWT_SECRET`: generate a private key of at least 32 characters in PowerShell: `$bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [BitConverter]::ToString($bytes).Replace('-', '').ToLower()`. Keep it secret; changing it signs everyone out.
   - `ALLOWED_ORIGINS`: optional local development origins, separated by commas. The deployed website and API use the same Render origin, so this variable can be omitted from Render. Keep it in local `.env` when using Vite on port 5173 and the API on port 4000.
   - `PORT`: use `4000` locally; Render supplies this in production.
   - `VITE_API_URL`: `http://localhost:4000` locally. Leave unset in production; the website calls the API and Socket.IO on the same Render origin.
3. Install and run:

   ```sh
   npm install
   npm run dev
   ```

   The API/Socket.IO server runs on port 4000 and Vite on port 5173.
4. Keep both dev processes running while using the app. If the browser says it cannot reach the auction server, check the API URL and confirm the server started successfully. Register with a username and password. Save the one-time recovery code shown at signup; only its hash is stored. Losing both the password and recovery code means the account cannot be recovered.

Guests can rejoin with their same temporary identity while their browser storage is retained. The guest name alone is not an account credential; signing out or clearing browser storage creates a different guest identity.

## Player CSV

See [`sample-players.csv`](./sample-players.csv). The host can load this bundled player pool directly from the lobby with **Use sample pool**, or import another CSV. Import errors identify the source row. Player lists are stored with their source filename, can be edited before the auction, and registered hosts can save/reuse them across rooms. Auction sets run capped batters, bowlers, wicketkeepers, and all-rounders first, followed by the same uncapped sets; order is randomized within each set. After manual auction end, the host may resume bidding on remaining players for squad corrections before team lock.

## Deployment guide (MongoDB Atlas + Render)

Deploy the entire app as one persistent Render Web Service. The root build compiles both the Express/Socket.IO backend and React frontend; Express serves the built website and API from the same Render origin. MongoDB Atlas stores accounts, rooms, player pools, and game state. This keeps the authoritative auction timers and realtime room broadcasts on the persistent server. Vercel is not used.

### 1. Prepare the project and GitHub repository

1. Install Node.js 20.19 or newer.
2. In VS Code, open the project folder (the folder containing the root `package.json`).
3. Run a local validation in the VS Code PowerShell terminal:

   ```powershell
   npm install
   npm run build
   npm test
   ```

4. Put the project in a private or public GitHub repository so Render can deploy it. In VS Code, use **Source Control → Initialize Repository**, review the files, make sure `.env` is not staged, then commit and publish the repository. Never publish `.env` or paste its secrets into GitHub.
5. Confirm `.gitignore` excludes `.env`. The checked-in `.env.example` contains placeholders and is safe to keep.

### 2. Create the MongoDB Atlas database

1. Sign in to MongoDB Atlas and create a project and an M0/free or paid cluster.
2. In **Database Access**, create a database user with a strong password. This database username/password is separate from your Atlas website login.
3. In **Network Access**, permit connections from the Render service. For a first test, Atlas can allow `0.0.0.0/0`; this exposes the database port to all IPs, so use a strong unique database password and replace this rule with Render's outbound/static IP addresses where your Render plan supports them.
4. In the cluster, choose **Connect → Drivers → Node.js** and copy the connection string. Replace `<username>`, `<password>`, `<cluster>`, and `<database>`. Use `ipl_auction` for the database name. URL-encode special characters in the database password.

   Example shape (not a working credential):

   ```text
   mongodb+srv://DB_USER:URL_ENCODED_PASSWORD@cluster.example.mongodb.net/ipl_auction?retryWrites=true&w=majority
   ```

Atlas creates the named database and collections when the application first writes data.

### 3. Deploy the complete website and API to Render

1. In Render, choose **New → Web Service** and connect the GitHub repository.
2. Configure the service:
   - **Name:** `bidtable` (or your preferred name)
   - **Root Directory:** repository root; leave blank if Render uses the root by default. Do not set it to `client` or `server`, because this is an npm workspace monorepo.
   - **Runtime:** Node
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - **Instances:** one Web Service instance for this MVP.
3. In the service's **Environment** settings, add:
   - `MONGODB_URI` = the Atlas connection string from step 2
   - `JWT_SECRET` = generate a private random secret of at least 32 characters
   - `PORT` is supplied by Render. It is normally not necessary to add it yourself.
   - Do not set `VITE_API_URL` in Render. The production frontend automatically uses its own Render origin for API and Socket.IO requests.
4. Create the service and wait for the deployment log to show that the API is listening.
5. Open the Render service URL, e.g. `https://bidtable.onrender.com`; it should display the app. Visit `https://YOUR-RENDER-SERVICE.onrender.com/health`; it should return `{"status":"ok"}`. Use the actual URL Render assigned you.

You can also create the Render service from the repository's [`render.yaml`](./render.yaml) Blueprint. Still review the root directory, build/start commands, and environment values before creating the service. In an existing Render service, push the changes to GitHub and let Render redeploy; the same URL will then serve the website at `/` as well as the API and realtime Socket.IO endpoint.

### 4. Verify the deployment

1. Open the Render service URL and register a test account.
2. Create a room, click **Use sample pool**, select a team, then join the room from a second browser/incognito window to check the room flow.
3. Confirm Render logs show successful API requests and no database errors. Confirm Atlas shows the application database after the first write.
4. Test realtime updates with two browser sessions. A failed health check usually means Render did not start or could not connect to Atlas. If the root page says `Cannot GET /`, check the Render build log and make sure the latest root build (`npm run build`) succeeded and includes `client/dist`.
5. Keep `.env` only for local development. Set production secrets in Render's environment settings; never commit them.

### Run the whole system locally

1. In the repository root, copy `.env.example` to `.env`.
2. Set `MONGODB_URI` to your Atlas connection string, `JWT_SECRET` to a private 32+ character secret, `ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173`, `PORT=4000`, and `VITE_API_URL=http://localhost:4000`.
3. In a VS Code terminal opened at the repository root, run:

   ```powershell
   npm install
   npm run dev
   ```

4. Leave that terminal running. Open `http://localhost:5173` in your browser. The API health check is `http://localhost:4000/health`.
5. Press **Ctrl+C** in the terminal to stop both local development servers.

Room occupancy is limited to 10 active player seats. Additional members join as spectators and receive live room state. The host can remove a player to open a seat; the player's team is retained. A spectator can take over that team, and the removed manager can rejoin as a spectator to watch that same team live or reclaim it if a player seat later becomes available.

## Tests

`npm test` runs focused backend and client tests for bid validation and tier display, purse and squad constraints, overseas limits, manual ending, trade validation, disqualification, CSV import, and export prompt generation.
