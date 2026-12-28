// Each stop has one address, a short lesson and the named frames recorded in capture.py.
// Titles and instructions also travel with the downloadable Wiki.
export const chapters = [
  {
    id: 'branch', label: 'Branches', title: 'Ask a question in the middle of an answer.',
    intro: 'A sentence catches your eye. Highlight it and ask right there. The answer opens beside the original, so you can follow the idea without interrupting your reading.',
    steps: [
      ['select', 'Select “air molecules” in the first reply. The question box appears beside your selection.'],
      ['ask', 'Ask “What about the Moon?” You can also choose a quick question like Why?'],
      ['beside', 'Follow the colored line. The Moon has its own conversation, and your original answer is still here.'],
    ],
    extra: 'A branch starts with the conversation up to the fork and your highlight. You can branch again from its answer.',
  },
  {
    id: 'sections', label: 'Sections & navigation', title: 'Get back to the exact sentence.',
    intro: 'Headings turn a long reply into a map. Jump to a section, fold the part you’ve finished, or return from a branch to the words that prompted it.',
    steps: [
      ['outline', 'Choose “The long way through” in the outline. On a narrow pane, tap the current heading to open the list.'],
      ['fold', 'Open the sunset branch from “a longer path”. Tap the heading’s chevron to fold the section.'],
      ['source', 'Tap “a longer path” below the sunset branch title. Digress unfolds the section and returns to the highlighted words.'],
    ],
    extra: 'To switch tangents, open Branches and search by title. Preview a branch before you jump.',
  },
  {
    id: 'diagram', label: 'Live diagrams', title: 'Ask about what you see.',
    intro: 'A reply can include an interactive JavaScript diagram. Move the sun, ask about the colors, then move it back. Your question keeps a picture of the moment you meant.',
    steps: [
      ['sunset', 'In the sunset branch, move the slider all the way to sunset.'],
      ['snapshot', 'Choose Ask about diagram. Check the snapshot, then ask “Where did the blue go?”'],
      ['noon', 'Bring the slider back to noon. The live diagram changes while the new branch keeps the sunset.'],
    ],
    extra: 'Try Play or step forward one frame at a time. Interactive widgets run inside a sandbox without network access.',
  },
  {
    id: 'views', label: 'Canvas & 3D', title: 'See how the questions fit together.',
    intro: 'The same conversation can be a row of open books or a map of every turn you took. Change views whenever you like.',
    steps: [
      ['tree', 'Open Branches to see which questions grew out of each other. Select one to preview it.'],
      ['canvas', 'Switch to Canvas. Drag the background to pan, zoom out for context, or open a card to read.'],
      ['space', 'Choose 3D Canvas in the view menu. Select a card and use Open in 2D to return to it.'],
    ],
    extra: 'Columns put answers side by side. Rows stack them. Zen hides the surrounding controls while you read.',
  },
  {
    id: 'library', label: 'Library & references', title: 'Save one section. Use it anywhere.',
    intro: 'Remember the explanation you’ll want tomorrow? Mark just that section. Library brings together saved passages from across your conversations.',
    steps: [
      ['mark', 'Mark “The long way through” from its section controls.'],
      ['shelf', 'Open Library and choose Marked. Select the passage to preview it or jump back to its source.'],
      ['mention', 'In another conversation, type @ and find the saved section. Select it to attach the reference to your question.'],
    ],
    extra: 'You can also reference a whole conversation, an individual branch, a document or a Wiki page.',
  },
  {
    id: 'reading', label: 'Reading a PDF', title: 'Bring the paper into the conversation.',
    intro: 'Keep the document beside your questions. A page citation takes you back to the evidence. A figure can start a branch of its own.',
    steps: [
      ['paper', 'In the browser demo, open the Bayes example in Demo conversations. Its PDF sits next to the discussion.'],
      ['figure', 'Open “How do I read this tree?” The cropped picture shows exactly which part of Figure 1 the question is about.'],
      ['dots', 'In the main reply, press Play to walk through 1,000 test results. Change the rates to see the counts update.'],
    ],
    extra: 'For your own reading, open a PDF or Markdown file. Select text to ask a question, or snip a diagram to ask about the picture.',
  },
  {
    id: 'wiki', label: 'Living Wiki', title: 'Turn the conversation into a field guide.',
    intro: 'A Wiki gathers related ideas into pages you can revisit. Jump from a sentence back to its source, or build an interactive page like the sky at the top of this tour.',
    steps: [
      ['guide', 'Open Wiki in the sky conversation. Its field guide links to the branches behind each observation.'],
      ['lab', 'Choose Sky study. Move the sun across the lake. This is the same interactive Wiki page you saw above.'],
      ['backlink', 'Follow the sunset link in the field guide to read the original explanation and try the diagram.'],
    ],
    extra: 'With a model connected, use Fold into Wiki to add a discovery to a page. For a short summary in the parent thread, choose Takeaway instead.',
  },
  {
    id: 'export', label: 'Export & share', title: 'Take a conversation with you.',
    intro: 'Your demo conversations live in this browser. Save one as a file to continue on another device, or send a snapshot in a link.',
    steps: [
      ['export', 'Open the arrow beside the conversation title and choose Export or share. On a phone, look under ⋯ → Conversation.'],
      ['file', 'Choose Digress file, review what to include, then select Export. Open the .digress file in another Digress to keep going.'],
      ['link', 'Choose Shareable link, review the size and select Copy link. Some apps cut off long links. Use a file if that happens.'],
    ],
    extra: 'The address bar’s #c= link points to a conversation in this browser. A #share= link contains the copy itself. Anyone with the full link can read it. Later edits stay here.',
  },
];
