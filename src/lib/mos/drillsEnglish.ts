import type { MosDrillQuestion } from './types';

type EnglishDrill = { prompt: string; options?: Record<number, string>; explanation: string };

const ENGLISH_DRILLS: Record<string, EnglishDrill> = {
  'dw-1': {
    prompt: 'In the MOS Word exam, where do you add the Subject or Keywords property to a document?',
    options: { 0: 'File → Info → Properties', 1: 'Review → Protect → Document Properties', 2: 'Insert → Quick Parts → Watermark', 3: 'Layout → Page Setup → Margins' },
    explanation: 'Document metadata such as Author, Title, Subject, and Keywords is always managed in Backstage: File → Info.',
  },
  'dw-2': {
    prompt: 'Which shortcut starts a new page at the cursor without pressing Enter many times?',
    explanation: 'Ctrl + Enter inserts a page break at the cursor. Shift + Enter only adds a line break inside the same paragraph.',
  },
  'dw-3': {
    prompt: 'What does the Format Painter button on the Home tab do?',
    options: { 0: 'Fills the background of the whole page', 1: 'Copies the formatting of the selection to other text', 2: 'Removes all bold, italic, and underline formatting', 3: 'Changes the color theme of every chart' },
    explanation: 'Format Painter quickly copies the font, size, color, and alignment of a sample paragraph to another paragraph.',
  },
  'dw-4': {
    prompt: 'What does an automatic table of contents use to find the headings in a document?',
    options: { 0: 'Lines that are bold and in capitals', 1: 'Paragraphs that use a Heading style (Heading 1, 2, 3...)', 2: 'Lines with a blue underline', 3: 'The first line of every page' },
    explanation: 'Word builds the table of contents from Heading styles or outline levels, not from manual bold formatting.',
  },
  'dw-5': {
    prompt: 'What is the main difference between a footnote and an endnote on the References tab?',
    options: { 0: 'A footnote appears at the bottom of the current page; endnotes are collected at the end of the document or section', 1: 'Footnotes are only for tables; endnotes are only for pictures', 2: 'Footnotes are not numbered automatically; endnotes are', 3: 'There is no difference, only the name changes between versions' },
    explanation: 'A footnote sits at the bottom of the page that contains its mark, while endnotes are gathered at the end of the text.',
  },
  'dw-6': {
    prompt: 'Which tab contains Watermark, Page Color, and Page Borders?',
    options: { 0: 'Home', 1: 'Insert', 2: 'Design', 3: 'View' },
    explanation: 'The Page Background group with Watermark, Page Color, and Page Borders is on the Design tab.',
  },
  'dw-7': {
    prompt: 'In the Find and Replace dialog (Ctrl + H), what is the standard way to replace every occurrence of an old word?',
    options: { 0: 'Select Find Next and correct each one by hand', 1: 'Enter the word to find and its replacement, then select Replace All', 2: 'Select the first paragraph, then select Replace', 3: 'Close the document and reopen it as read-only' },
    explanation: 'Replace All changes every occurrence at once, so nothing is missed in the MOS exam.',
  },
  'dw-8': {
    prompt: 'Which option keeps a heading on the same page as the paragraph that follows it?',
    options: { 1: 'Keep with next' },
    explanation: 'Keep with next makes the current paragraph stay on the same page as the next one.',
  },
  'dw-9': {
    prompt: '[Expert] Which break do you insert so that page 1 is portrait and page 2 is landscape in the same Word document?',
    explanation: 'Each section stores its own Page Setup. Only a Section Break (Next Page) lets orientation, margins, or headers change independently.',
  },
  'dw-10': {
    prompt: '[Expert] What must pictures have before you can insert an automatic Table of Figures?',
    options: { 1: 'Caption' },
    explanation: 'A Table of Figures collects the captions (Figure 1, Figure 2...) created with References → Insert Caption.',
  },
  'dw-11': {
    prompt: '[Expert] When reviewing with Track Changes, which option lets readers add comments without editing the text?',
    explanation: 'Restrict Editing with the Comments permission locks the content but still lets collaborators leave comments.',
  },
  'dw-12': {
    prompt: '[Expert] Which margin option keeps the inside margin equal on odd and even pages when you print a two-sided bound document?',
    options: { 1: 'Mirror Margins' },
    explanation: 'Mirror Margins turns the left and right margins into inside and outside margins that mirror each other on facing pages.',
  },
  'de-1': {
    prompt: 'What does the formula =B3*$E$1 become when you copy it down to row 4?',
    explanation: 'B3 is a relative reference, so it becomes B4. $E$1 locks both the column and the row, so it stays the same.',
  },
  'de-2': {
    prompt: 'Which function counts the cells in a range that meet one condition?',
    explanation: 'COUNTIF(range, criteria) counts the matching cells; COUNTA counts every cell that is not empty.',
  },
  'de-3': {
    prompt: 'In =VLOOKUP(B3, BangGia!$A$2:$B$5, 2, FALSE), what does the last argument FALSE (or 0) mean?',
    options: { 0: 'Allow an approximate smaller match', 1: 'Require an exact match', 2: 'Return 0 when nothing is found', 3: 'Sort the BangGia table in descending order' },
    explanation: 'With range_lookup set to FALSE (or 0), VLOOKUP must find the exact lookup value.',
  },
  'de-4': {
    prompt: 'What is the result of =LEFT("VN-LAP-01", 2)?',
    explanation: 'LEFT(text, num_chars) takes 2 characters from the left of the text, which gives "VN".',
  },
  'de-5': {
    prompt: 'Which cell do you select before Freeze Panes to keep rows 1 and 2 in place while you scroll down a long sheet?',
    options: { 0: 'Cell A1', 1: 'Cell A2', 2: 'Cell A3', 3: 'Cell B2' },
    explanation: 'Freeze Panes locks every row above and every column to the left of the selected cell, so selecting A3 locks rows 1 and 2.',
  },
  'de-6': {
    prompt: 'What is the correct SUMIF syntax to add F3:F8 for the rows where C3:C8 equals "MOS-A"?',
    explanation: 'The syntax is SUMIF(criteria_range, criteria, sum_range): the criteria range comes first and the range to add comes last.',
  },
  'de-7': {
    prompt: 'What is the most common reason that a cell with a number shows "###"?',
    options: { 0: 'The formula divides by 0', 1: 'The column is too narrow to show the whole number', 2: 'The function name is misspelled', 3: 'The cell is locked' },
    explanation: '### means that the column is narrower than the formatted number. Widen the column or use AutoFit.',
  },
  'de-8': {
    prompt: 'Where do you set the header row to repeat at the top of every printed page of a long sheet?',
    options: { 1: 'Page Layout → Print Titles (Rows to repeat at top)' },
    explanation: 'Freeze Panes only affects the screen. To repeat headers in print, use Print Titles on the Page Layout tab.',
  },
  'de-9': {
    prompt: '[Expert] Unlike SUMIF, where does sum_range go in the SUMIFS function?',
    options: { 0: 'It is the first argument, right after the opening parenthesis', 1: 'It is the last argument, after the criteria pairs', 2: 'It is the second argument, after the first criteria range', 3: 'SUMIFS does not need sum_range' },
    explanation: 'SUMIFS(sum_range, criteria_range1, criteria1, ...) puts the range to add first so that more criteria pairs can follow it.',
  },
  'de-10': {
    prompt: '[Expert] Why is INDEX(..., MATCH(..., 0)) often preferred to VLOOKUP in the MOS Expert exam?',
    options: { 0: 'It can look up a column to the left of the key column and does not break when columns are inserted', 1: 'INDEX/MATCH applies currency formatting automatically', 2: 'VLOOKUP does not work in Excel 365', 3: 'MATCH does not need an exact-match argument' },
    explanation: 'VLOOKUP only looks to the right of the first column with a fixed column number. INDEX/MATCH looks in any direction and survives changes to the table.',
  },
  'de-11': {
    prompt: '[Expert] Which function catches #N/A or #DIV/0! and shows a friendly value such as "No code" instead?',
    explanation: 'IFERROR(value, value_if_error) returns the normal result when there is no error and the fallback value when any formula error occurs.',
  },
  'de-12': {
    prompt: '[Expert] Which function combines several conditions that must all be true (sales >= 500 AND service >= 2 years) inside IF?',
    options: { 0: 'AND(condition_1, condition_2)', 1: 'SUM(condition_1, condition_2)', 2: 'CONCAT(condition_1, condition_2)', 3: 'BOTH(condition_1, condition_2)' },
    explanation: 'AND returns TRUE only when every condition is true. It is usually nested as the logical_test argument of IF.',
  },
  'dp-1': {
    prompt: 'What is the basic difference between Transitions and Animations in PowerPoint?',
    options: { 0: 'Transitions apply between slides; Animations apply to individual objects on a slide', 1: 'Transitions are only for text; Animations are only for pictures', 2: 'Transitions run automatically; Animations do not run in the slide show', 3: 'The two features are identical' },
    explanation: 'A transition controls how one slide changes to the next. An animation controls the movement of an object on the slide.',
  },
  'dp-2': {
    prompt: 'Where do you change the logo, fonts, or footer for the whole presentation at once?',
    explanation: 'Slide Master controls the base layouts of the whole presentation, so one edit updates every slide.',
  },
  'dp-3': {
    prompt: 'What happens when a slide is hidden with Hide Slide?',
    options: { 0: 'The slide is permanently removed from the .pptx file', 1: 'The slide stays in the editing view but is skipped in the slide show', 2: 'The slide can no longer be edited', 3: 'The slide turns black and white' },
    explanation: 'Hide Slide keeps the slide in the file for reference and only skips it during a normal slide show.',
  },
  'dp-4': {
    prompt: 'Which tab do you open to change the slide size from Widescreen (16:9) to Standard (4:3)?',
    options: { 0: 'Insert', 1: 'Design → Slide Size', 2: 'Slide Show', 3: 'Review' },
    explanation: 'Slide Size is in the Customize group on the Design tab.',
  },
  'dp-5': {
    prompt: 'After you choose Fade and set the duration to 1.25 s on Slide 1, which button applies it to every other slide?',
    options: { 0: 'Preview', 1: 'Apply To All' },
    explanation: 'Apply To All copies the transition and duration of the current slide to the whole presentation.',
  },
  'dp-6': {
    prompt: 'Which option makes a presentation repeat at an exhibition booth until Esc is pressed?',
    options: { 0: 'Slide Show → Set Up Slide Show → Loop continuously until Esc', 1: 'Design → Format Background → Loop background picture', 2: 'Animations → Repeat forever', 3: 'File → AutoSave continuously' },
    explanation: '“Loop continuously until Esc” is in the Set Up Slide Show dialog.',
  },
  'dp-7': {
    prompt: 'Which shortcut starts the slide show from the current slide instead of Slide 1?',
    explanation: 'F5 starts from Slide 1; Shift + F5 starts from the selected slide.',
  },
  'dp-8': {
    prompt: 'What is the main purpose of Speaker Notes in PowerPoint?',
    options: { 0: 'To show text on the projector for the audience to read', 1: 'To hold talking points that the presenter sees in Presenter View or prints as Notes pages', 2: 'To replace the footer', 3: 'To lock the slide content' },
    explanation: 'Speaker Notes remind the presenter of the key points in Presenter View without cluttering the slide.',
  },
  'dp-9': {
    prompt: '[Expert] What problem does Custom Slide Show solve?',
    options: { 0: 'Creating several selected versions of one .pptx file for different audiences', 1: 'Exporting a PowerPoint file to Excel', 2: 'Turning every picture black and white', 3: 'Translating the whole presentation automatically' },
    explanation: 'Custom Slide Show keeps one source file and lets you choose a subset of slides for managers, engineers, or VIP guests.',
  },
  'dp-10': {
    prompt: '[Expert] Which Start option makes an object animate at the same moment as the animation before it?',
    explanation: 'With Previous runs together with the animation just before it; After Previous waits until that animation ends.',
  },
  'dp-11': {
    prompt: '[Expert] How does “Browsed at a kiosk (full screen)” differ from the normal presenter mode?',
    options: { 0: 'It loops automatically and ignores mouse clicks, except on links or timed slide changes', 1: 'It shows only Slide 1', 2: 'It turns off all transitions', 3: 'It does not support 16:9 screens' },
    explanation: 'Kiosk mode is made for unattended displays, so it always loops and only advances by set timings or navigation buttons.',
  },
  'dp-12': {
    prompt: '[Expert] What is the difference between Handout Master and Notes Master in the MOS PowerPoint exam?',
    options: { 0: 'Handout Master formats printouts with several slides per page for the audience; Notes Master formats printouts of one slide with its speaker notes', 1: 'Handout Master only changes the background color; Notes Master only changes the font', 2: 'The two features are identical', 3: 'Notes Master only works on macOS' },
    explanation: 'Handout Master manages the handout layout (2/4/6 slides per page), while Notes Master controls the page with one slide and the notes below it.',
  },
  'dw-v2016-1': {
    prompt: '[MOS 2016 · 77-725] What is the biggest format change in the MOS Word 2016 exam compared with MOS 2013?',
    options: { 0: 'It uses the Multi-Project model: several short independent projects instead of one large file', 1: 'Questions about tables were removed', 2: 'Only a multiple-choice theory test is graded', 3: 'The 50-minute time limit was removed' },
    explanation: 'From MOS 2016 (77-725), Certiport uses the Multi-Project structure with 5–7 independent real-world projects of 4–6 tasks each.',
  },
  'dw-v2016-2': {
    prompt: '[MOS 2016 · 77-726] What must you do before you select Insert Index to create an index in Word 2016 Expert?',
    options: { 0: 'Mark the terms with Mark Entry (Alt + Shift + X)', 1: 'Change every keyword to Heading 1', 2: 'Add a comment to every keyword', 3: 'Change the paper size to Letter' },
    explanation: 'Insert Index only collects terms that were tagged with an XE field through Mark Entry.',
  },
  'dw-v2019-1': {
    prompt: '[MOS 2019 · MO-100] Which tab do you open to check accessibility or fill in Subject/Keywords before you publish a document?',
    options: { 0: 'File → Info', 1: 'Insert → Header & Footer', 2: 'Design → Themes' },
    explanation: 'Document Properties (Subject, Keywords) and Check for Issues / Accessibility are both in Backstage: File → Info.',
  },
  'dw-v2019-2': {
    prompt: '[MOS 2019 · MO-101] Which paragraph setting makes a chapter heading always start on a new page without a separate page break?',
    options: { 0: 'Page break before' },
    explanation: 'Page break before attaches the new-page rule to the heading itself, which is cleaner and more reliable than a manual page break.',
  },
  'dw-v365-1': {
    prompt: '[MOS 365 · MO-110] In Word 365, what do you do when a review comment has been handled but you want to keep the discussion?',
    options: { 0: 'Mark it as resolved (Resolve Comment)', 1: 'Delete all the text that contains the comment', 2: 'Change the page color to gray', 3: 'Turn off page numbers' },
    explanation: 'Resolve dims a finished thread and keeps the whole discussion so that you can look it up later.',
  },
  'dw-v365-2': {
    prompt: '[MOS 365 · MO-111] What happens to the citations and the automatic bibliography when you change the style from APA to IEEE on the References tab?',
    options: { 0: 'Every citation is reformatted automatically in the numbered IEEE style [1], [2]', 1: 'They are cleared and every source must be entered again', 2: 'Only the cover page font changes', 3: 'They become footnotes' },
    explanation: 'Managed sources let you switch between APA, IEEE, Chicago, and MLA at once without retyping the references.',
  },
  'de-v2016-1': {
    prompt: '[MOS 2016 · 77-727] In standard Excel 2016, which function joins several text strings when TEXTJOIN is not available?',
    options: { 0: 'CONCATENATE (or the & operator)' },
    explanation: 'Standard Excel 2016 (77-727) joins text with CONCATENATE or the & operator.',
  },
  'de-v2016-2': {
    prompt: '[MOS 2016 · 77-728] Which combination of functions finds the employee (column A) with the highest sales (column E) in the Excel 2016 Expert exam?',
    explanation: 'The name column (A) is to the left of the sales column (E), so VLOOKUP cannot reach it. Combine INDEX with MATCH and MAX.',
  },
  'de-v2019-1': {
    prompt: '[MOS 2019 · MO-200] Which function, new from the MO-200 exam, joins a range with a separator and skips empty cells?',
    explanation: 'TEXTJOIN takes the separator once, and TRUE as the second argument makes it ignore every empty cell.',
  },
  'de-v2019-2': {
    prompt: '[MOS 2019 · MO-201] In IFS(condition_1, result_1, condition_2, result_2, TRUE, "Other"), what is TRUE in the last pair for?',
    options: { 0: 'It is the default (else) branch that prevents #N/A when no earlier condition matches', 1: 'It forces the data to be sorted in ascending order', 2: 'It shows the result in capitals', 3: 'It locks the formula so that it cannot be copied' },
    explanation: 'IFS has no value_if_false argument like IF, so TRUE in the last pair catches every remaining case.',
  },
  'de-v365-1': {
    prompt: '[MOS 365 · MO-210] What is the main advantage of XLOOKUP over VLOOKUP in the MO-210/MO-211 exams?',
    options: { 0: 'It matches exactly by default, looks left or right, and has a built-in if_not_found argument', 1: 'It only works when the table is sorted from A to Z', 2: 'It requires you to count the column number', 3: 'It does not need a return range' },
    explanation: 'XLOOKUP has separate lookup_array and return_array arguments, so inserted columns do not break it. It matches exactly by default and has a fallback value.',
  },
  'de-v365-2': {
    prompt: '[MOS 365 · MO-211] Which dynamic array function in Microsoft 365 returns the distinct values of a column?',
    explanation: 'UNIQUE(array) returns a spill range with the distinct items of the source range.',
  },
  'dp-v2016-1': {
    prompt: '[MOS 2016 · 77-729] Which group of standard transitions is common in the PowerPoint 2016 exam (77-729)?',
    explanation: 'Exam 77-729 tests standard Subtle/Exciting transitions such as Fade, Push, Wipe, and Split, with Duration and Apply To All.',
  },
  'dp-v2016-2': {
    prompt: '[MOS 2016 · 77-729+] Which master view do you open to set up handouts with 6 slides per page?',
    explanation: 'Handout Master controls the number of slides per handout page (1, 2, 3, 4, 6, 9) and the printed headers and footers.',
  },
  'dp-v2019-1': {
    prompt: '[MOS 2019 · MO-300] Which transition in the MO-300 exam moves shared objects smoothly between two consecutive slides?',
    options: { 0: 'Morph' },
    explanation: 'Morph automatically blends the position, size, and color of objects that appear on two consecutive slides.',
  },
  'dp-v2019-2': {
    prompt: '[MOS 2019 · MO-300+] What do Sections give you when you edit and navigate a long presentation?',
    options: { 0: 'They group slides by topic, let you collapse or move a whole group, and make Summary/Section Zoom quick to create', 1: 'They delete all speaker notes', 2: 'They compress pictures to black and white', 3: 'They block export to PDF' },
    explanation: 'Sections organize a long presentation and work directly with the Zoom feature in PowerPoint 2019/365.',
  },
  'dp-v365-1': {
    prompt: '[MOS 365 · MO-310] Does a review comment on a slide in PowerPoint 365 appear in the full-screen slide show?',
    options: { 0: 'No. The audience does not see it; it is only for collaboration and review while editing', 1: 'Yes, in red text in the middle of the screen', 2: 'It becomes the slide title', 3: 'It hides the whole slide' },
    explanation: 'Comments are review information for the editing stage and are completely separate from the slide show.',
  },
  'dp-v365-2': {
    prompt: '[MOS 365 · MO-310+] Which two settings make a presentation loop by itself at an exhibition booth with set timings?',
    options: { 0: 'Advance Slide After (seconds) on the slides + Kiosk mode / Loop continuously in Set Up Slide Show', 1: 'Hide Slide on every slide + Reading View', 2: 'Remove all transitions + set the size to 4:3', 3: 'Only turn on Slide Number in the footer' },
    explanation: 'You need a timed change on every slide (Advance After) and Kiosk / Loop with Use Timings so that the loop runs by itself.',
  },
};

export function drillInEnglish(question: MosDrillQuestion): MosDrillQuestion {
  const english = ENGLISH_DRILLS[question.id];
  if (!english) return question;
  return {
    ...question,
    prompt: english.prompt,
    options: question.options.map((option, index) => english.options?.[index] ?? option) as MosDrillQuestion['options'],
    explanation: english.explanation,
  };
}
