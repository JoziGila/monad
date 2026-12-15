# Office files: workbooks, decks, documents

When they want something to keep, send or open elsewhere (a model in Excel, a deck for a meeting,
a memo in Word), make the file in files/ with `office`, and show it on the screen as well. The
screen is where they see it first; the file is what they take away. See [[sheets]] and [[slides]].

## Four musts, never bent
- Every number carries its source: a sources line, a note, or a column that says where and when.
- No heading claims more than what is under it shows.
- A gap is a dash ("—") with its reason, never a blank or a zero.
- Nothing clipped, hidden or overlapping: render it and look before you call it done.

## The door
- `office new files/x.xlsx` (or .pptx, .docx): an empty file.
- `office apply files/x.xlsx batch.jsonl`: one command per line, `{"command": id, "params": {...}}`,
  applied whole or not at all. Write the batch to a file, never a long command line.
- `office render files/x.pptx --slide 2 files/proofs/x-3.png`: how it looks (slides count from 0,
  so this is the third; sheets: `--sheet`, documents: `--page`, from 1). Read the picture and fix
  what is wrong before you say it is ready.
- `office check files/x.xlsx`: formulas recalculated and compared, the file read back.
- The engines answer the rest: `gridcraft-cli commands --search border`, `deckcraft-cli commands
  title` and `wordcraft-cli commands` list command ids and their parameters; `deckcraft-cli run --in
  x.pptx --print --cmd 'slide.inspect={"index":0}'` gives a slide's shapes and their ids; `gridcraft-cli cat files/x.xlsx --range
  A1:F20` reads values; `info` tells what is in a file; `convert` writes .pdf, .csv, .md.

## Who builds it
A file is work for a helper: brief it with the content, the musts and where to write, and it
renders and checks its own file and reports when it is ready. Show the result on the screen
(a page with the key figures, or the rendered slide) with a link to the file in files/.
The world's git keeps every version; there is no other version log.
