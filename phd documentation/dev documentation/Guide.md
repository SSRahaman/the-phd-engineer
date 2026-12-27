# The Guide in the dashboard

The Guide is written for a person with no technical background. The owner asked for this on 22 December 2026. The text is in `src/lib/guide.ts`, and `src/components/GuideView.tsx` shows it. Claude reads the same text with `phd_guide`.

## Write a section

- Say what the feature does for the reader, then how to use it.
- Explain a technical word where it first appears, or add it to **Words you will see**.
- For each command, name the folder. After the steps, say what the reader should see.
- Put what only Claude needs in the last section.
- Start each numbered list at 1 and keep it in one piece. The renderer starts again at 1 after a command block.

`GuideSection.group` sets the heading on the left. Keep the sections of one group together. Previous and Next follow the order of the list. Keep the `id` of a section, because links use it.

The list on the left stays in view, so a new section always starts at its title. Previous and Next also move the focus to that title, after it has changed, so a screen reader reads the new name.

## Keep three guides in agreement

**Connect a computer** and **Control background sync** are also in `GUIDE.md` and in user chapter 05. Change them together.

`test/guide.test.ts` checks that each link, `phd` command and tool exists, that no Markdown is left over as text, and that every line on background sync says the same in the three places.
