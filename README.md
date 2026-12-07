# IPL Auction Simulator

A real-time, room-based IPL-style auction game. The Express service is authoritative for bids and auction state; MongoDB persists accounts and room data. Guest identities are temporary and do not have friends or durable account profiles.

## Requirements and defaults

- CSV headers: `name,role,status,basePrice`; `status` is `Indian` or `Overseas`, and prices/purse/bids are integer lakhs.
- New rooms start with a 12,000 lakh (₹120 crore) purse and a 5-second bidding clock. The editable default bid ladder is 5 lakh below 1 crore, 10 lakh from 1–2 crore, 20 lakh from 2–5 crore, and 25 lakh above 5 crore. This is a simulation setting inspired by IPL-style auction increments, not an official rulebook.
- Teams may choose an IPL franchise identity or a custom name. Duplicate names are blocked case-insensitively unless the host enables them.
- Tournament prompt options: round-robin, single-elimination, double-elimination; Impact Player is off by default. The prompt is for an external AI; the app does not simulate matches.

## Local setup

1. Install Node.js 20.19 or newer and create a MongoDB Atlas database.
2. Copy `.env.example` to `.env` in the repository root and fill in:
   - `MONGODB_URI`: Atlas → **Connect** → **Drivers** → copy the connection string, replace `<username>`, `<password>`, `<cluster>`, and `<database>`. URL-encode special characters in the database password.
   - `JWT_SECRET`: generate a private key of at least 32 characters in PowerShell: `$bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [BitConverter]::ToString($bytes).Replace('-', '').ToLower()`. Keep it secret; changing it signs everyone out.
   - `ALLOWED_ORIGINS`: comma-separated browser origins, e.g. `http://localhost:5173,https://your-app.vercel.app` (no path or trailing slash).
   - `PORT`: use `4000` locally; Render supplies this in production.
   - `VITE_API_URL`: `http://localhost:4000` locally; set to the Render service origin in Vercel project environment variables.
3. Install and run:

   ```sh
   npm install
   npm run dev
   ```

   The API/Socket.IO server runs on port 4000 and Vite on port 5173.
4. Keep both dev processes running while using the app. If the browser says it cannot reach the auction server, check the API URL and confirm the server started successfully. Register with a username and password. Save the one-time recovery code shown at signup; only its hash is stored. Losing both the password and recovery code means the account cannot be recovered.

Guests can rejoin with their same temporary identity while their browser storage is retained. The guest name alone is not an account credential; signing out or clearing browser storage creates a different guest identity.

## Player CSV

See [`sample-players.csv`](./sample-players.csv). The host can load this bundled 337-player pool directly from the lobby with **Use sample pool · 337 players**, or import another CSV. Import errors identify the source row. Player lists are stored with their source filename, can be edited before the auction, and registered hosts can save/reuse them across rooms. After manual auction end, the host may resume bidding on remaining players for squad corrections before team lock.

## Deployment guide (MongoDB Atlas + Render + Vercel)

The selected deployment is two services: the React website on Vercel and the persistent Express/Socket.IO API on Render. MongoDB Atlas stores accounts, rooms, player pools, and game state. Deploy the API first, then the website. The backend remains a persistent Render Web Service; do not convert it to an ordinary Vercel Express function because its auction timers and room broadcasts currently depend on the persistent single-instance Socket.IO server. No Vercel service binding is needed: the browser calls the Render API using the public `VITE_API_URL`.

### 1. Prepare the project and GitHub repository

1. Install Node.js 20.19 or newer.
2. In VS Code, open the project folder (the folder containing the root `package.json`).
3. Run a local validation in the VS Code PowerShell terminal:

   ```powershell
   npm install
   npm run build
   npm test
   ```

4. Put the project in a private or public GitHub repository so Render and Vercel can deploy it. In VS Code, use **Source Control → Initialize Repository**, review the files, make sure `.env` is not staged, then commit and publish the repository. Never publish `.env` or paste its secrets into GitHub.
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

### 3. Deploy the API to Render

1. In Render, choose **New → Web Service** and connect the GitHub repository.
2. Configure the service:
   - **Name:** `ipl-auction-api` (or your preferred name)
   - **Root Directory:** repository root; leave blank if Render uses the root by default. Do not set it to `client` or `server`, because this is an npm workspace monorepo.
   - **Runtime:** Node
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - **Instances:** one Web Service instance for this MVP.
3. In the service's **Environment** settings, add:
   - `MONGODB_URI` = the Atlas connection string from step 2
   - `JWT_SECRET` = a private random secret of at least 32 characters (Render can generate a value; use the same value if you also run a separate environment that must accept the same tokens)
   - `ALLOWED_ORIGINS` = `http://localhost:5173` for now; add the deployed Vercel origin after step 4
   - `PORT` is supplied by Render. It is normally not necessary to add it yourself.
4. Create the service and wait for the deployment log to show that the API is listening.
5. Copy the Render service URL, e.g. `https://ipl-auction-api.onrender.com`. Visit `https://YOUR-RENDER-SERVICE.onrender.com/health`; it should return `{"status":"ok"}`. Use the actual URL Render assigned you.

You can also create the Render service from the repository's [`render.yaml`](./render.yaml) Blueprint. Still review the root directory, build/start commands, and environment values before creating the service.

### 4. Deploy the website to Vercel

1. In Vercel, choose **Add New → Project**, import the same GitHub repository, and configure:
   - **Root Directory:** repository root (the folder containing the root `package.json` and `vercel.json`; not `client` or `server`), so npm can see the `client` workspace. If this is set to `client`, `npm run build -w client` fails with “No workspaces found.”
   - **Framework Preset:** Vite, if Vercel does not detect it automatically.
   - **Install Command:** `npm install`
   - **Build Command:** `npm run build -w client`
   - **Output Directory:** `client/dist`
2. Add this environment variable for **Production** (and Preview too, if you want preview deployments to use the API):
   - `VITE_API_URL` = the Render service origin from step 3, for example `https://ipl-auction-api.onrender.com`. Do not add `/api`, a path, or a trailing slash.
3. Deploy the project. Copy the site's origin, for example `https://your-auction-app.vercel.app`. Use the real origin Vercel assigned, not the example.

The repository's [`vercel.json`](./vercel.json) already specifies the build command, output directory, and SPA rewrite. Do not add Atlas or JWT secrets to Vercel; only the public API URL belongs there.

### 5. Connect Render CORS to Vercel

1. Go back to the Render API service's **Environment** settings.
2. Set `ALLOWED_ORIGINS` to a comma-separated list containing the exact frontend origins, with no path and no trailing slash. For example:

   ```text
   http://localhost:5173,https://your-auction-app.vercel.app
   ```

   Add any Vercel preview origin only if you intend to use it. Do not put the Render API URL in this list; this setting is for browser website origins.
3. Save the change and wait for Render to redeploy/restart.
4. If you change `VITE_API_URL` in Vercel later, trigger a new Vercel deployment because Vite embeds that value in the built frontend.

### 6. Verify the deployed app

1. Open the Vercel website URL and register a test account.
2. Create a room, click **Use sample pool · 337 players**, select a team, then join the same room from a second browser/incognito window to check the room flow.
3. Confirm the Render logs show successful API requests and no database or CORS errors. Confirm Atlas shows the application database after the first write.
4. Test realtime updates with two browser sessions. A failed health check usually means Render did not start or could not connect to Atlas. A browser CORS error usually means the exact Vercel origin is missing from `ALLOWED_ORIGINS`. A connection error can also mean the Vercel `VITE_API_URL` is wrong or the frontend was not redeployed after changing it.
5. Keep `.env` only for local development. Set production secrets in Render's environment settings; never commit them.

### Run the whole system locally

1. In the repository root, copy `.env.example` to `.env`.
2. Set `MONGODB_URI` to your Atlas connection string, `JWT_SECRET` to a private 32+ character secret, `ALLOWED_ORIGINS=http://localhost:5173`, `PORT=4000`, and `VITE_API_URL=http://localhost:4000`.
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
