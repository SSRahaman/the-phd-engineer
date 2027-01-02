[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Find a conversation or continue on another Mac

A session is a Claude Code conversation. The dashboard can keep a copy of the messages so you can pick up on another connected computer.

## Find the right conversation

1. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions). It is in the menu on the left. On a phone, the three lines at the top open the menu.
2. Type a word into **Search sessions**. The search looks at the name, the first question, the folder and the computer. **Starred only** shows the ones you gave a star.
3. Choose the conversation.

![The Sessions page, with the search box and Starred only above the list of conversations](screen%20shots/sessions-find.webp)

**You should see** what you wrote and what Claude answered. What you wrote while Claude was still working stands there too, and so do your answers to its questions. A conversation from 28 December 2026 or earlier can lack them. In a long conversation, **Go to the latest turn** takes you to its end. For the conversations of one project only, open **Projects → My website → Sessions**.

**Not in Projects** beside a conversation means that its folder has no project, or that the project was deleted. You can read the conversation as before.

## Give a conversation a name

1. Open the conversation and choose the three dots at the top.
2. Choose **Rename**. Type a name such as `Contact button review`, then choose **Save**.

![An open conversation, with Rename in the menu behind the three dots](screen%20shots/session-rename.webp)

**You should see** the new name here, in the list and on **Home**. The star at the top marks a conversation that you return to often. If you give no name, you see the one from Claude Code, such as after `/rename`.

## Open an earlier conversation again

Claude Code keeps your conversations on the Mac, in many folders. `phd sessions` shows all of them in one list, also those that are not in the dashboard. It works without the internet.

1. Open Terminal. Any folder will do.
2. Run `phd sessions`. Each conversation has its name, its folder and its ID.
3. Type the number of the conversation and press **Return**. To search, type a word of its name instead. To leave, press **Return** without a number.

![Terminal after phd sessions, with three conversations, their folders and IDs, and the question for a number](screen%20shots/sessions-list.webp)

**You should see** Claude Code open with that conversation, in the folder where it began. Run `phd sessions open` to go straight to the latest one.

**Another Claude account.** Sign in to Claude Code with it as usual. The conversations belong to the Mac, so the list stays the same and you can continue each of them.

**From the dashboard.** Open the conversation in [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions). The box below the title shows its ID, its folder and the command that continues it. Choose **Copy command**, paste it into Terminal and press **Return**.

![An open conversation, with the box that shows the session ID, the folder and the command to copy](screen%20shots/session-continue.webp)

More that you can do in Terminal. Type the name of your conversation in place of NAME, or the first 8 signs of its ID:

| You want to | Type |
| --- | --- |
| Give it a name | `phd sessions name "NAME" "NEW NAME"` |
| Give it a star, or take the star away | `phd sessions star "NAME"` or `phd sessions unstar "NAME"` |
| See only those with a star | `phd sessions --starred` |
| Try something in a copy, and keep the conversation as it is | `phd sessions open "NAME" --fork` |
| Ask one question without opening a window | `phd sessions open "NAME" -- -p "YOUR QUESTION"` |
| Save it in the dashboard now | `phd sessions send "NAME"` |

A conversation that is saved in the dashboard shows both there too. Claude Code shows the name when you open the conversation.

**It says "unknown command".** This Mac has an older `phd`. [Update it](05-connect-mac.md), then try again.

**It is open in another window.** Go on in that window. Two windows with the same conversation do not see each other’s work.

**Its folder is not there any more.** You moved or renamed it. In Terminal, go to the folder in which Claude should work now. Then run the command that `phd` shows, with `--here` at its end.

**One question says that the conversation was started with another account.** This can happen with `-p`. Add `--allow-account-switch` at the end of the command.

Claude Code deletes a conversation that you did not use for 30 days. One that is saved in the dashboard stays, and `phd sessions open "NAME"` brings it back.

## If a conversation is missing

1. On the Mac where you used Claude Code, open Terminal in the **project folder**. To get there, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**.
2. Run `phd status`. Check the project beside **this folder**. The line **sessions** says how many conversations are on this machine, and how many of them are **fully uploaded**.
3. If the second number is lower, run `phd sync --no-files`. This sends the project’s saved conversations, including any file contents in the messages. It skips the separate report about memory files and skills.
4. Open **Projects → your project → Sessions** and look for your Mac.

**A folder with several services.** Each service keeps its own conversations. Run these commands in the folder of the service. To send those of every linked folder on this Mac at once, run `phd sync --all`.

**It says 0 on this machine.** Check where you started Claude Code. A conversation belongs to the folder in which you typed `claude`. When that folder has no project, the conversation stays on this Mac, and Claude Code [says so](#if-claude-code-says-that-a-conversation-is-not-saved). Conversations from Codex or the Claude website do not appear here. The `~/.claude/skills` folder holds instructions and tools. Claude Code stores conversation files in `~/.claude/projects`.

**A conversation has 0 turns.** Claude can save a session record without any messages.

**It is still missing.** Run `phd doctor`. It checks the sign-in and the connection to Claude Code, and names the command that repairs each problem. Then open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices). If your Mac is marked offline, choose **Resume device**.

**To check the next automatic upload**, start a **new Claude Code session** in the linked folder. Ask a short question and wait for the reply. Then load **Sessions** again.

## If Claude Code says that a conversation is not saved

You started Claude Code in a folder that has no project, and Claude works in the folder of a project now. The conversation stays on this Mac. Claude Code says so under your question, once a day.

![A line below a question in Claude Code says that this conversation is not saved, because Claude was started in the folder My product, which has no project](screen%20shots/session-not-saved.webp)

Do you want to keep the conversations of that folder in the dashboard? Then give it a project.

1. Open Terminal in the folder that the line names. To get there, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**.
2. Type the command that the line names and press **Return**. It is `phd link --all` for a folder with several services in it, and `phd link` for any other.
3. Read what Terminal shows, and answer it. After `phd link --all`, type `y` and press **Return**. [Several services in one folder](13-several-services.md) explains the list.
4. Go back to Claude Code and ask your next question.

**You should see** the whole conversation in [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions), in the project of that folder.

**Is the folder private?** Then do nothing. Its conversations stay on this Mac. What you ask while Claude works in the folder of a project stands under **Activity** of that project, as before.

## If you worked without a connection

A conversation that ended while the dashboard could not be reached is sent later by itself.

1. Go online and start Claude Code in any linked folder. The waiting conversations are sent in the background, the newest first.
2. To send them at once, run `phd sync` in a linked folder.
3. To check, run `phd status`. While something waits, it says **1 session is not sent yet**. When the line is gone, everything has arrived.

Do this within 30 days. After that, Claude Code deletes its own conversation files.

## Before leaving the first Mac

1. Wait for Claude to finish. Save the files you edited.
2. Open Terminal in the project folder and run `phd status`. Check the project beside **this folder**.
3. Run `phd sync`. A yellow line names a memory file that was too long to send whole, or says how many files were left out. That is about the notes of Claude, and not about your conversation.

![Terminal after phd status, which names the project, and phd sync, which sends one conversation](screen%20shots/phd-sync.webp)

**You should see** how many conversations were checked. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions) and check that your conversation ends with the latest message.

This sends only the conversation. Bring the project files to the second Mac separately, for example with Git, and check there that you have the right files and branch.

## On the second Mac

[Connect the second Mac](05-connect-mac.md) first. If its copy of the project is not linked yet, run `phd link` in that folder and choose the **same existing project**.

1. On the second Mac, open Terminal. Any folder will do.
2. Run `phd sessions --cloud`. It lists your conversations from all your computers.
3. Type the number of the conversation and press **Return**.
4. Check that the last message is where you left off. Ask Claude to summarize the next step before making changes.

![Terminal after phd sessions --cloud, with a conversation from the Office Mac that is brought here and opened](screen%20shots/sessions-cloud.webp)

**You should see** Claude Code open with the earlier conversation, in the folder of the same project on this Mac.

**It says that no folder on this computer is linked to that project.** Bring the files of the project to this Mac, for example with Git. Open Terminal in that folder, run `phd link` and choose the same project. Then start again with step 2.

**Back on the first Mac**, open the conversation with `phd sessions` again. The messages from the second Mac come first. Avoid editing the same conversation on two Macs at once. If both have messages that the other lacks, `phd` opens the one on this Mac and says so. If the list is empty, check the sign-in and the device before creating a second project.

Removing a synced conversation from the dashboard does not erase the original on your Mac. Check both locations if you are cleaning up sensitive information.

---

[← Previous](06-work-with-claude.md)  ·  [Contents](README.md)  ·  [Next · Keep decisions, instructions and plans together →](08-knowledge.md)
