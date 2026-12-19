# Run and maintain JobOS without a coding assistant

**Student Edition** · Follow the [French setup guide](https://redaelfer.github.io/JobOS/) or open `LISEZ-MOI.txt`. The student data directory is `%LOCALAPPDATA%\JobOS-Student`. The graduate defaults and source checkout paths below apply to the original edition.

JobOS is a normal local application. You do not need this chat, Codex CLI, a coding assistant subscription or a hosted generation API to run it with downloaded Ollama models. Keep this guide with the project; **Help & local setup** inside the app also contains the essential steps.

## Install on another computer (Windows)

This creates a separate workspace for the person using that computer. It does not change or synchronize the original computer's preferences, CV, offers or contacts.

1. Install **Node.js 24 LTS** (the tested major version; the project requires 24 or newer) from the [official Node.js download page](https://nodejs.org/en/download). npm is included. Install [Git for Windows](https://git-scm.com/install/windows), and use Chrome for the Indeed extension workflow. Close and reopen PowerShell after installation.
2. Check the prerequisites:

```powershell
node --version
npm.cmd --version
git --version
```

3. Download the application and install its locked dependencies:

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\source" | Out-Null
Set-Location "$env:USERPROFILE\source"
git clone https://github.com/redaelfer/JobOS.git JobOS
Set-Location .\JobOS
npm.cmd ci
npm.cmd run check
npm.cmd start
```

Use `npm.cmd ci` for a fresh installation: it uses `package-lock.json`. `npm.cmd install` also installs dependencies, but can update the lockfile. If the JobOS folder already exists, open it instead of cloning over it. A GitHub **Code → Download ZIP** also works after extraction, but updating with `git pull` requires the Git clone.

4. Open [JobOS on this computer](http://127.0.0.1:4317/) in Chrome. Keep the terminal running. On the first start, JobOS creates a new local database and pairing token. No `.env` file or API key is required for the local model/public-search setup.
5. In [AI models](http://127.0.0.1:4317/#models), find **Download models on this computer**, select `qwen3:4b`, and click **Download model**. This is a separate download; npm does not install model weights. The Windows app installer installs/starts the portable Ollama runtime when needed. Wait for completion, **Refresh installed models**, then **Use this model**. Click **Test saved model**.
6. Choose **Use local model + public search**, then **Test live search**. This setup needs no Docker or hosted LLM key. The model runs locally; finding fresh jobs and researching employers still need internet and readable websites. Model speed depends on the new computer's RAM/GPU. If the built-in Ollama installer fails, follow the manual installation in [LOCAL-SETUP.md](LOCAL-SETUP.md) using the [official Ollama Windows download](https://ollama.com/download/windows).
7. Install the Chrome extension: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and choose `source\JobOS\extension` under your Windows user folder. In **JobOS → Settings**, copy this new workspace's pairing token. In the extension's **Connection settings**, use `http://127.0.0.1:4317`, paste that token, and save. Refresh JobOS in the same Chrome profile. Do not reuse the original computer's token.
8. Set the student's preferences using the next section before starting a search. For CV/email preparation, supply the student's own truthful LaTeX CV through **Settings → Master main.tex & drafts**. PDF compilation requires a separate LaTeX installation; the `.tex` and email drafts remain available if no compiler is installed. See **Daily use** below.

The clone contains the application, not private `.env`, `main.tex`, `data/`, downloaded models, saved offers or API keys. Do not copy another candidate's private workspace for a new student. Docker/SearXNG, a LaTeX compiler, and FreeLLMAPI are optional separate installations; `npm ci` does not install them. Start with public search and add services only if you need them.

On later days:

```powershell
Set-Location "$env:USERPROFILE\source\JobOS"
npm.cmd start
```

Or double-click `START-JOBOS.cmd`. Stop the app with **Ctrl+C**. To update a Git clone, stop it, run `git pull --ff-only`, then `npm.cmd ci`, and start it again. Reload the extension if its files changed. If Git reports local changes, keep those changes and resolve them before updating; do not discard private work.

## Networking PFE student profile

On the **new computer**, open [Settings → Search preferences](http://127.0.0.1:4317/#search). Replace the software/data graduate defaults with:

| Field | Value |
| --- | --- |
| Your target domains | `Réseaux, Systèmes et réseaux, Network engineering, Network administration, Network security, Télécommunications` |
| Preferred location | `Morocco` (change it if the student wants another country) |
| Experience level | `Internship` |
| Exclude terms | `senior, lead, manager, responsable, confirmé, expert` |
| Posted within | `Last 30 days` |
| Broader coverage | Checked to include older/undated readable postings for manual availability review |

Click **Save domains**. In **Indeed search connection** on the same page, set:

- **Indeed source:** `Chrome session · JobOS extension (recommended)`.
- **Indeed opportunities:** `Use general location and experience preferences`.
- Click **Save Indeed settings**.

Remove `PFE`, `stage`, `internship`, `intern` and `stagiaire` from **Exclude terms** if present. Those terms actively exclude the internships the student wants. PFE means *projet de fin d'études*; recruiters also use *stage de fin d'études*. Remove `unpaid` too if the student wants to see unpaid internships; retain it only if they want to exclude them. The graduate-specific **Morocco roles + junior remote** preset is not the appropriate choice for this profile.

**Current matching limitation:** Internship is a search preference, not a strict “PFE only” contract filter. Networking uses custom domain text matching, rather than the expanded software/data role families. Searches may include ordinary employment or miss unusual wording. Review the contract, student eligibility, location and required dates in each description. To run a narrower follow-up search, replace the domains with `PFE réseaux, Stage réseaux, Stage systèmes, Network internship, Network intern, Stage télécommunications`, save, then start a new search. These phrases are narrower and can miss relevant offers, so keep the broader profile for coverage. Do not add `PFE` alone as a domain: that would cover unrelated fields.

Open **Offers** and choose **Search LinkedIn** or **Search Indeed**. Each searches only the selected site; start the other separately when ready. Keep the selected site's controller and its browsing tab open. Matching readable offers are saved, up to 100 distinct Indeed matches per run. Unreadable pages are skipped and retained as links for manual review; a dedicated “retry all unreadable” batch is not implemented. Verification/sign-in still require the student's action. A paused run keeps its original preference snapshot: start a new search after changing the profile.

Use the student's own CV and actual networking projects/skills for tailoring. JobOS can draft the CV and HR email, but the student must review them and send the email themselves. No coding assistant account is required for this setup.

## Start it

Prerequisites: Node.js 24 or newer, this project folder, and its npm dependencies. The optional SearXNG route also requires Docker Desktop. Install dependencies once with internet access:

```powershell
cd C:\Users\ROG\Pictures\ensias\project\JOB
npm ci
npm start
```

On later starts, run only `npm start` in that folder. Keep this terminal open. Open <http://127.0.0.1:4317/>. If the app already opens, do not start a second server. To stop JobOS, press Ctrl+C in its server terminal. This keeps saved data. Docker/Ollama are separate services and may keep running.

On Windows, you can also double-click **START-JOBOS.cmd** after installing dependencies. If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm` in every command below; no execution-policy change is needed. For example, `npm.cmd run doctor`.

To check services from another terminal:

```powershell
npm run doctor
```

Doctor uses local HTTP checks and prints setup facts only. It does not generate text, search public sites, send a CV or consume an AI API quota. A service being reachable does not establish model quality or live website access.

## Choose Indeed coverage

For graduate employment searches across LinkedIn and Indeed, add `PFE, stage, internship, intern, stagiaire` to **Exclude terms** and save your search preferences. This excludes internship openings, including **projet de fin d’études**, **stage de fin d’études** and pre-employment internships. Previous internships mentioned as accepted experience in a regular job do not exclude that job. Start a fresh search after changing these terms; a paused Indeed run keeps its old preference snapshot.

For Indeed search coverage, open **Settings → Search preferences → Indeed search connection** and select **Indeed opportunities → Morocco roles + junior remote**, then **Save Indeed settings**. The next Search Indeed includes relevant Morocco roles even without “junior” in the title, excludes explicit advanced requirements, and keeps remote roles only with junior/entry-level evidence and no recognized country restriction excluding Morocco. Read the eligibility warnings before applying. Existing saved offers stay available for your own review; this setting does not clean them up automatically or change LinkedIn searches.

## Download a model from the app

1. Open **AI models** in the sidebar.
2. Find **Download models on this computer**. This form is separate from the provider/API-key form.
3. In **Model to download**, select `qwen3:4b` for the smaller starter, or `qwen3:8b` if you have more memory and accept a larger download. You can enter another local text model's exact name from the [official Ollama library](https://ollama.com/library). Cloud models are rejected by this local download workflow.
4. Click **Download model**. The app installs/starts its official portable Ollama runtime when needed, downloads the model and shows progress. Leave JobOS running. Retrying a partially downloaded model reuses available download data.
5. Wait for completion, click **Refresh installed models**, then **Use this model** next to the downloaded model.
6. Click **Test saved model**. It uses a tiny synthetic JSON prompt, not your CV. A successful test checks basic generation, not every future prompt or the quality of its advice.

Downloading alone keeps the active provider, search choice and keys unchanged. **Use this model** selects local Ollama at `127.0.0.1:11434` and preserves the search choice. Installed models stay on this computer across app restarts. Larger models need more disk/RAM/VRAM; context length and output length add memory/time costs. The current official Qwen3 catalog lists about 2.5 GB for 4B and 5.2 GB for 8B, excluding context/runtime overhead. [Official catalog](https://ollama.com/library/qwen3).

Terminal alternative while JobOS is running:

```powershell
npm run model:download -- qwen3:4b
```

To download and explicitly select that model:

```powershell
npm run model:download -- qwen3:4b --use
```

These commands use the same authenticated download workflow and show progress. They do not require a coding model or an Ollama command on PATH. Use another terminal for them; keep the JobOS server terminal running. A conflicting active AI workflow is rejected. After switching, test the model in the app.

## Search LinkedIn or Indeed

1. After updating, restart JobOS. In Chrome, open `chrome://extensions`, reload **JobOS** and check that its version is **0.5.0** or newer. For a first install, enable Developer mode and use **Load unpacked** to select this project's `extension` folder.
2. In the Chrome profile where you're signed in to LinkedIn, refresh [JobOS](http://127.0.0.1:4317/#pipeline). The extension cannot run in the Codex in-app browser. Do not paste passwords or session cookies into JobOS.
3. [Search preferences](http://127.0.0.1:4317/#search) has separate **LinkedIn search connection** and **Indeed search connection** controls. Both default to **Chrome session**. The browser setup checks only detect extension support. To use server access instead, select **Configured search provider** and save the connection for that site. The live search test in AI models checks that server provider.
4. On **Offers**, click **Search LinkedIn**. The first time, choose **Allow access to LinkedIn** in the controller. Leave the controller and LinkedIn tab open. You can use the rest of Chrome normally. JobOS visits one job at a time, saves readable matches as it goes and shows progress. **Search Indeed** works separately with its own permission.
5. Keep JobOS open in Chrome. If a posting tab disappears or the connection drops, the controller retries after 10 seconds. If the controller itself closes or fails to open, JobOS reopens it from the same saved page. You can choose **Retry now** or **Pause retries** during the countdown. Chrome can delay background timers while the computer sleeps or tabs are suspended.
6. A deliberate **Pause**, a sign-in or verification request, a permissions problem or a site rate limit waits for you. Handle the prompt in the site tab or respect the requested wait, then click **Resume**. Use **Open / resume** on Offers to reopen the controller. **Stop** keeps saved offers and contacts. Starting a new search while paused ends the earlier search.
7. On completion, check **LinkedIn search review** or **Indeed search review** for counts and links to skipped unreadable pages. Review them manually or use the extension's single-job capture. **New in last search** narrows the list to new records. LinkedIn has no fixed match count. Indeed stops at 100 matching offers. Both depend on what the site displays and allows.

Readable roles are checked against saved fields/level/exclusions and the date window. Older/undated roles remain marked for review when broader coverage is enabled. Posting identity deduplicates variants; closed, expired and deleted offers stay excluded, while a distinct posting at the same employer may appear. Recruiting research uses the separate configured web source and can still be blocked. Nothing is applied to or sent automatically.

To use your configured search API or the older public-server path instead, choose **Configured search provider** and save the connection for that site before a new run. Opening Indeed manually does not fix HTTP 403 in that mode because server requests do not use Chrome cookies. No route guarantees exhaustive coverage or bypasses site restrictions.

## Close several offers together

To show just one site's offers, click **LinkedIn** or **Indeed** in the Source buttons above the list. **All sources** shows all posting sites again, including employer pages. This combines with your other filters and does not start or change either search.

In **Offers**, tick the boxes in the **Select** column to the left of the job titles. Click **Close selected (N)** above the list to close them in one click. The header checkbox selects every visible eligible offer; **Clear selection** unchecks them. Filters remove hidden offers from the selection, and newly detected offers stay unchecked. Contacts, notes and CV/email drafts remain saved. Use **Stage → Closed** to see or reopen closed offers. A different posting from the same company can still appear.

If the app says a selected offer changed, refresh and select again. No offers in that request were closed. Bulk closing is separate from **Expire all confirmed**, which archives postings with reviewed closure evidence.

## Choose search independently

Downloaded models process text; they do not contain current vacancies or provide unlimited access to LinkedIn.

For local SearXNG:

1. Install Docker Desktop once if it is missing.
2. In **AI models**, click **Install / start local search**.
3. Click **Use local model + local search**.
4. Click **Test live search**. It sends a generic public query, not the CV.

If you prefer no Docker, click **Use local model + public search** and **Test live search**. It requests public LinkedIn/web sources directly. Both routes require internet for new jobs and can be blocked by websites. SearXNG runs locally but forwards public role/company terms to upstream engines; it does not receive CV input. Partial upstream outages are labeled rather than hidden.

Terminal setup alternative:

```powershell
docker desktop start
node scripts/setup-local-search.js
```

The SearXNG service is bound to `127.0.0.1:8888`. Its container is named `jobos-searxng`. Setup reuses the owned container and its configuration; it does not delete an unrelated container with that name.

After this one-time setup, a search using **Local SearXNG** automatically starts Docker Desktop on Windows and the installed JobOS search container if needed. Progress appears in the current search while the Docker engine starts, with a two-minute readiness limit. Keep JobOS open. If startup fails, open Docker Desktop to complete any initial setup or check its error, then retry. Search does not install Docker or download a missing container image; use **Install / start local search** for initial setup. A custom search port/address remains manually managed. The app does not start services when you merely open it, and does not enable scheduled searches. Docker may keep running after a search finishes.

## Understand the repeated HTTP 429 error

`Ollama web search ... HTTP 429` identifies **hosted Ollama search**, not downloaded Ollama generation. An earlier saved run can still display that error after you switch sources. Search reports show the saved attempt's date/source and your **current** source. Old records are preserved; a settings change does not retry them.

Check **AI models → Live search source**. For the local setup it should be **Local SearXNG · no API key**, with `http://127.0.0.1:8888`, or choose the public route. Test the current setup. Then start a new search yourself. Do not repeatedly retry an exhausted hosted API; its error does not tell you when the quota resets.

## Daily use

1. In **Settings → Search preferences**, save your domains, experience level, location and date window once. A new workspace starts with data science, ML, AI engineering, full-stack and data engineering; graduate/entry level; Morocco and eligible remote roles; and 30 days. Existing preferences are kept.
2. Open **Offers** and click **Search LinkedIn** or **Search Indeed**. No CV is needed and searches are manual. Verified batches appear as they arrive. Choose **New in last search** to isolate what was actually added. If a source fails, retry just that source; its results join the original search. LinkedIn has no fixed result quota. Indeed stops at 100 distinct matching offers per search; it may check more pages to find them. Older/undated postings are marked for availability review; an unknown date is not a new publication.
3. Read the posting, keywords and contact evidence. Published recruiting addresses appear first. Employer lookup runs separately. A general business address, a contact published for an earlier vacancy, or an unconfirmed professional profile is not a verified HR email.
4. For a role you want, click **Tailor CV & email**. Save your accurate master `main.tex` once via **Settings → Master main.tex & drafts**. JobOS analyzes the requirements and drafts using this master, without a second CV upload. The offer language is selected by default (French/English); change it if needed. Review the separate CV and use **Copy recipient**, **Copy subject** and **Copy body**. Nothing is sent automatically.
5. Use **Close** to skip an offer. Use **Check saved offers in browser** to find postings that explicitly stopped accepting applications. Review each notice and link, then select **Move to Expired** or **Expire all confirmed**. See archived postings with **Stage → Expired**. The archive keeps contacts, notes and drafts; jobs you already applied for also keep their application stage. A different posting from that employer can still appear.

PDF compilation needs an installed/configured LaTeX compiler. If PDF compilation is unavailable, the separate `.tex` source and editable email can still be reviewed; see the draft's notes. Do not overwrite the master to fix a tailored draft. Never accept invented qualifications or contact details from a model.

### Check whether saved offers still accept applications

1. Use the Chrome profile where you open LinkedIn. At `chrome://extensions`, reload the **JobOS — job capture & Indeed search** extension after updating it. For a first installation, choose **Developer mode → Load unpacked** and select the project's `extension` folder. Refresh the JobOS tab.
2. In **Applications → Application availability**, click **Check saved offers in browser**. If Chrome requests access, review the listed posting sites and allow them. Keep the JobOS review tab open while it checks each posting.
3. Review the notice and posting link. Click **Move to Expired**, or **Expire all confirmed** after the check finishes. Blocked/unreadable pages remain available only for manual review. An expired posting is not a rejection; Applied and later stages are preserved.

## Optional API alternatives

For a separate local gateway shared by JobOS, Codex CLI and Claude Code, see [FREELLMAPI.md](FREELLMAPI.md). It starts with downloaded Ollama; cloud providers remain explicit choices with their own quotas. The guide includes local launch commands, private key management and the small model's coding limitations.

For coding independently of the app, open the separate sibling app at C:\Users\ROG\Pictures\ensias\project\freellmapi (see [gateway guide](FREELLMAPI.md)) in VS Code. From that folder use `npm.cmd start`, `npm.cmd run codex` or `npm.cmd run claude`; pass `-- --cwd "C:\path\to\your-project"` to choose the project to work on. It contains the gateway source/private state and launchers, while sharing the installed Ollama service/weights.

In **AI models**, use **Configure Groq** or **Configure free OpenRouter**, or choose an existing provider. Create a key in your own account, paste it into the password field, and **Save AI settings**. You can select **Tavily Search · free tier** separately and enter its search key. Test generation and search independently. No `.env` edit or server restart is needed for app-saved keys.

Keys are private local files, never returned to the browser or included in workspace exports. Free APIs have account-specific quotas; this app does not guarantee current access or enable paid plans. OpenRouter's profile accepts only its free router or `:free` models. Hosted generation receives the CV/job input you submit; select local Ollama to keep generation local. See [LOCAL-AI-WORKFLOW.md](LOCAL-AI-WORKFLOW.md) for account links and limits.

## Troubleshooting without an assistant

| Symptom | Action |
| --- | --- |
| Browser cannot open JobOS | Run `npm start` in this folder and leave it open. Run `npm run doctor` in a second terminal. |
| Port 4317 is already in use | Open the existing app/server first. Stop only your known JobOS server with Ctrl+C if you need to restart it. |
| Dependencies missing | With internet, run `npm ci`, then `npm start`. |
| Ollama unreachable | Use the app's Download model control to install/start it, or start an existing official Ollama installation; refresh installed models. |
| No installed models | Download `qwen3:4b`, wait for success, then refresh and select it. |
| Model download failed | Check model name, internet and free disk space; retry the same name. Cloud tags are not local downloads. |
| Model fails on a long CV | Keep the full truthful input; choose another downloaded model/context setting or explicitly select an API provider. Larger context uses more memory. The app rejects oversized/unfinished input/output instead of silently truncating it. |
| SearXNG unreachable | Start Docker Desktop, then Install / start local search. Check that port 8888 is free. |
| Search engine or job page blocked | No challenge is bypassed. Retry later or capture an offer manually. Local analysis of saved full descriptions can continue. |
| Old HTTP 429 still displayed | Read the attempt date/source and current source. Test the current setup; the old report is not automatically rerun or erased. |
| Settings conflict | Click Reload saved settings before saving a stale form. Do not paste keys into chat. |
| Browser shows old controls | Refresh the page after updating/restarting the app. |

## Offline use, backups and project checks

With Node, dependencies, an installed model and Ollama running, saved records and local analysis/drafts do not need a hosted LLM account. New models, new vacancies, contact research and missing LaTeX packages need internet. An API provider needs its service/account access even if this app runs locally.

Back up the project and its private `data/`, master `main.tex`, and `.env` to a private location. Keep secrets and CV files out of Git/public uploads. The workspace export is useful for records but is not a complete service/model/draft/credential backup. Stop JobOS before copying its database files; preserve related SQLite WAL/SHM files if present. Downloaded portable Ollama models and SearXNG configuration/cache live under ignored data folders; an independently installed Ollama may store its models elsewhere.

After changing application code, run:

```powershell
npm test
npm run check
```

These tests/checks do not require a coding assistant. Keep this guide and [LOCAL-AI-WORKFLOW.md](LOCAL-AI-WORKFLOW.md) available even if you lose access to hosted AI services.


## Capture an Indeed offer manually

Open the full Indeed offer, then click the JobOS extension. Version **0.4.1+** reads both the older layout and the newer standalone posting layout. Review the filled title, company, location, posting URL and description, then click **Save opportunity**. If the page was still loading, use **Capture current job again**. Capture reads the visible posting and does not open an application or send your CV. After updating extension files, reload JobOS at `chrome://extensions` and reopen its popup; for a running search, resume from JobOS to open the updated controller.
