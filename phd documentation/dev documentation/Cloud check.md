# Cloud check

**Settings → Cloud** has one line for each part of the setup and says whether it works. `./deploy/deploy.sh status` prints the same lines in a terminal, and so does `sudo /opt/phd/bin/phdctl check` on a Mac. All of them ask `cloudStatus()` in `src/lib/cloudStatus.ts`.

It answers by doing each thing. It writes a document and reads it back, and it puts a file in the storage and takes it out again.

## The rule

**A warning means that a person has something to do, and it says what.** A line of the type `CloudCheck` that is not `ok` needs a `fix`, so the compiler refuses a warning without a way out.

- **What leaves nobody anything to do is "Working"**, also when it is not the best there is. A warning that is none teaches people to skip the real ones.
- **The way out is for the server that this dashboard runs on.** `K_SERVICE` is Cloud Run, `PHD_PLATFORM=macmini` is a Mac set up by the kit, and everything else is a rented server. The deploy script would put a second dashboard on Cloud Run, so it never stands on the other two. The one exception is its step `provision`, which makes the database and its indexes and starts no service. The commands of `phdctl` stand only on a Mac.
- **"Could not ask" is never an answer.** It has its own sentence and says to open the page again in a few minutes (`ASK_AGAIN`). It is no number either: `indexes.missing` is `null` then, and the panel **Database indexes** says "not checked". It said "0 missing" beside a database that nobody could ask (#card2011).
- **A way out that says "run `./deploy/deploy.sh` again" must be safe for every dashboard.** The script keeps the region, the database, the prefix, the files, the address and the size that the running service has (`resolve_region`, `resolve_place` and their neighbours). It goes by the version that people use (`use_version`): the newest one may never have started, and an update then finished a move that had failed (#card2010). It stops when it cannot read the service, and when a run would leave the data behind (`guard_data`, `--data-copied`): the files stay in the bucket, and the clean-up deletes those that the new database does not know. Until #card1998 a run without `--database` moved the dashboard to an empty database. An option with a default of its own is a trap here: take the default only when there is no service yet. The command names the service when it is not called `phd-engineer` (`deployCommand()` in `src/lib/runtime.ts`), because without the name it would be about another dashboard (#card1999).

The owner asked about a warning that meant nothing (#card1917). Readers of that fix then found more of them, nearly all away from Cloud Run (#card1918).

## When a line warns

| Line | It warns or fails | It does not |
| --- | --- | --- |
| **Database write** | The mark in `settings/selfcheck` is the same after the write as before it | Another check wrote at the same moment. That proves a write too |
| **Indexes** | Firestore refused a question for want of an index since this check began. The server has one record of the refusals, and no check clears it. When each one did, the second of two checks at the same moment took away what the first had not read yet, and the first said that every index answers (#card2011) | |
| **File storage** | A new file cannot be stored, read back and deleted. With the files on a disk it also opens one old file of each folder (`openOneOfEach`). Files that somebody copied there can belong to another user: a new one was stored well beside them, no old one opened, and the line said that all works (#card2005) | |
| **Bucket folders** | The storage cannot be asked ([Files](Files.md#the-folders-of-the-bucket)) | A folder is not there yet |
| **File privacy** | It fails when somebody without the key can read a file, list the files or store one. It warns when that could not be found out: a dropped connection, an outage (5xx), "too many requests" (429) or an answer that breaks off is no refusal (#card1920). The three questions are asked at once and have 5 seconds. One after the other, a single one without an answer took the time of the rest, and an open bucket on a slow storage read as "could not check" (#card2011) | A Google bucket or files on a disk: the setting or the machine decides there, and no line is shown. A rule of the storage that opens only one folder: the questions are about the top level, and the line says so |
| **Big files** | On Cloud Run, or with an S3 bucket, the app cannot sign an upload address. One fault at Google is remembered for ten minutes, so the way out says to wait before it names the deploy | A Google bucket used from another server: the way through the app is the normal one there |
| **Public address** | `PHD_PUBLIC_URL` is empty. It fails when it is not the address alone, such as `phd.example.com` or `https://phd.example.com/app`: every link puts its own path behind it, so nobody who is signed out gets a page. `deploy.sh --url` refuses such an address | |
| **Visitor address** | A request came through a proxy and still counts as this machine | `phdctl check` asks on the Mac itself |
| **Daily clean-up** | Nothing ran for two nights, or one part of it has not worked for that long. The line says which, because each has another way out. It also warns when `PHD_CRON_SECRET` is empty | One night failed: the next one tries again. The next night is still to come: the workspace is new, a backup was loaded here, or a deploy has just set up the job |
| **Nightly backup** | The newest finished copy is older than 36 hours, or none was finished 36 hours after the folder was made. The folder is not there: on a Mac the disk with the backups is away, and the line says to connect it (#card2005). `setup.sh` makes an empty folder anew when it starts the nightly job, so a setup that took days is no missed night | The first night is still to come. The database is elsewhere: the line is then called **Nightly backup of the files** (below). The dashboard uses the Mac's own database again and the newest copy is from before: the line says that it holds the files only, and the coming night mends it |
| **Database durability** | PostgreSQL on this Mac leaves the last commits in the drive's cache | The database is on another server, which has a disk of its own |
| **Owner** | Nobody claimed the workspace, or it could not be asked | |
| **Sign-in** | None of the ways in that are switched on is set up. It fails when `PHD_IDENTITY` is a word that the app does not know, because that stops every way in. This is asked first (`identityCheck`), and the line about Firebase is then left out: it would say the same | A way in is switched off or not set up, and another one works |
| **Passwords (Firebase)** | Firebase does not answer with this key. A key that is limited to websites, to addresses or to other APIs is a fault of the key, not of the network. What is changed at Google counts at once. Another key has to be stored first | |

**How a request through a proxy is told apart.** `x-forwarded-host` alone says nothing: Next adds it, and `x-forwarded-for`, to every request that has none. So a request counts as proxied when it has `cf-ray` or `via`, when it asks for a name that is not this machine, or when the page that sent it (`Referer`) has another name open.

**How the clean-up is known to run.** `runHousekeeping()` in `src/lib/files.ts` writes down in `settings/housekeeping` when it ran (`at`) and what each part did. A part that failed has the reason (`error`) and the last run in which it worked (`since`). `cleanupCheck()` reads that. Before #card1921 the line looked only whether the scheduler's secret is set, and said "removed once a day" also when nothing had run for weeks.

- **A part that fails is a sentence in the report. It does not stop the others and does not throw.** Without a report, a run that fails looks like a scheduler that does not call.
- **Each part has its own time.** Two parts that fail for one night each are not one part that has failed for two nights.
- **The line says whether things are cleaned up, not whether the scheduler works.** Where nothing ran for 20 hours, a visit to **Files** starts the clean-up too (`housekeepingIfDue()`). After a run of the scheduler it waits 26 hours, because the next one is due after 24, and one run reads the whole workspace (#card2088).
- **A deploy never starts the clean-up.** It can point at the wrong database, or at files that were just moved. What the clean-up finds unused there it deletes for good, and until the night somebody can still see it. People look for that under **Files**, so a visit starts nothing within a day after a deploy or after a backup was loaded (next point). So that nobody reads the old warning until then, the script's last call (`POST /api/cron/setup?scheduled=1`) notes in `settings/housekeeping-scheduled` that the job was set up.
- **The day of rest does not wait for a script (#card2088).** The script's call comes last, when the new version already answers, and it does not come at all where the job is paused or could not be made. So the app looks for itself. On Cloud Run each deploy has a name (`K_REVISION`): the first visit that would start the clean-up only writes down that this version was here (`rateLimits/housekeeping-version-…`), and the version waits a day from then on. A restore writes its time into the new database before the dashboard starts: the app's own in `settings/restored`, the one of the Mac kit in `settings/housekeeping-scheduled`. On another server a deploy has no name, so there only a restore gives a day, and `deploy/CLOUDS.md` says to look on the same day.
- **Two nights are given once.** A note that no run followed keeps its time, however often somebody deploys. With a new time each day the line said "in the coming night" for ever, also when the job never got through. The warning then names the day on which the job was set up and sends the owner to the job in Cloud Scheduler, because another deploy would mend nothing.
- **The job may live in another region than the dashboard.** Nine regions of Cloud Run have no Cloud Scheduler. It only calls the address, so `scheduler_region` in `deploy/deploy.sh` takes one nearby. A job that somebody paused stays paused, and the script says so.

**A database elsewhere.** A Mac's nightly copy can hold only the Mac's own PostgreSQL. When `PHD_DATABASE_URL` names another one, the copy holds the files and nothing else (#card1919). This is said in the name of the line and not as a warning. Whether the other server makes backups cannot be seen from here, so a warning would stand for ever, also for somebody who took care of it. The address may hold a password, so neither the page nor the script of the night reads it for this: `phd-start.sh` compares it at each start and passes on `PHD_DATABASE_ELSEWHERE=1`, to the app as a setting and to the script in `/opt/phd/etc/database.env`.

Only a start of the dashboard writes that note (#card2012), because only a start opens the stored address. `setup.sh` once wrote the first one itself where an older kit had left none. When the build failed or nothing was new, no start followed, and each night then left out the database that was still in use. So these are two questions:

| Question | Answered by | Asked by |
|---|---|---|
| Which database does the app use now? | The note | The nightly copy, `phdctl status` |
| Which one does its next start open? | The stored address (`phdctl database-elsewhere`) | An update and a roll-back, for what they promise and for the way back that they name |

The nightly copy goes by the first answer alone. `phdctl backup-now`, which an update and a removal use too, leaves the Mac's own database out only when both answers are "one elsewhere". Between a new address and the restart they differ, and an app that an older kit started has left no note at all. Then that copy holds the Mac's own database in any case, `phdctl status` names the restart, and `phdctl restore` wants it first. A copy too many does no harm. One without the data in use does.

## How long a check may take

The page waits 30 seconds for all of its lines together (`LIMIT_MS` in `src/components/board/api.ts`). When the answer comes later, it shows no line at all, also not the one that names the broken part.

- **One question has 15 seconds** (`LINE_MS`). Two have more: **File privacy** has 5 seconds for the questions of a stranger on top, or 15 in a check with repair, and to make the folders may take a minute. The longer time is for the deploy: "could not check" is a warning, so a bucket that was open and busy let the script end well. After one without an answer nothing more is asked of the same part, so a part that is silent costs this once.
- **All questions of a check for the page have 22 seconds** (`CHECK_MS`). A limit for each question is not enough: a database that took 2.4 seconds for each call, with nothing broken, needed 31 for the whole list (#card2011). The 8 seconds between are for the way there and back, and for the sign-in of the request, which reads the database twice before the check begins.
- **What the end of the check left out is named in the last line, Not checked.** That is a question that was not asked any more, or one that was cut short. It gets no warning of its own, because a part that is slow and well would read as a broken one. The line sends the person to **Create folders**.
- **A check with repair has no such end.** That is the button **Create folders**, the last step of a deploy, `deploy.sh status` and `phdctl check`. Whoever starts one waits for longer, so no question is cut short by the end of the check. The 15 seconds for one question remain, and what lies behind a silent part is not asked here either.
- **The storage is asked while the database is.** With the server's way out cut, both are silent, and one wait after the other was as long as the page waits.
- **What follows the first question to the storage is asked at once.** A list of files that never came held up the question whether everybody on the internet can read the files.

`test/cloudSlow.test.ts` goes through these states on a clock of its own, so half a minute is over in a few milliseconds.

## Adding a line

1. Return a `CloudCheck`. Think first of the person who reads it: what should they do now? If there is nothing, the state is `ok`.
2. Ask it on all three kinds of server. `test/cloudLines.test.ts` does: when all is well no line may warn, and when something is broken each line names a way out that fits the server.
3. Ask through `ask()`, with the label of the line. It gives up after 15 seconds, or when the whole check is over. A storage that never answers had held the first write for nine minutes, and the page showed nothing. When the answer is `null`, add no line: the last one names yours. When one part gave no answer, do not ask the next question about the same part.
4. A line that reads the database asks through `fromDatabase()`, and only while `answers` is true. One question without an answer is enough: the line that got none says so, and the others that need the database are left out. Before, `phdctl check` waited for a silent database for ever (#card1920).
5. Never put a key, a token or a full path in a line. The page shows only whether a secret is set. An error goes through `faultLine()` (`src/lib/fmt.ts`), which leaves only the name of a file: the system's own words hold its whole path (#card1918). A text of your own that names a file puts the path in single quotes. Without them a path ends for `faultLine()` at the first space, and a folder's name can have one (#card2011).
6. Think of two checks at the same moment: the page opens in two windows, or a deploy ends. What a check writes has a name of its own, and what it reads in a record that all of them share counts only from its own beginning (#card2011).
