# Highlight System Test

This document exercises the highlight system: text-quote anchors resolved against the rendered text.

## Test 1: Single Occurrence

This is a unique phrase that appears only once.

Try highlighting "unique phrase" - it should work perfectly since it only appears once.

## Test 2: Multiple Occurrences (Exact Match)

The word test appears multiple times.
Highlight the first test.
Highlight the second test.
Highlight the third test.

Each should be tracked separately, disambiguated by its surrounding context.

## Test 3: Whitespace Variations

This    has    multiple    spaces.

The markdown source has multiple spaces, but HTML collapses them. Matching ignores whitespace differences, so this highlight also survives the paragraph being re-wrapped.

## Test 4: Mixed Content

Here is some **bold text** and some *italic text* and some `inline code`.

Try highlighting across the bold/italic boundaries - anchors use the rendered text, so the markdown syntax does not matter. Then add a second highlight that overlaps the first.

## Test 5: Code Blocks

```javascript
function test() {
  return "hello world";
}
```

Try highlighting text inside code blocks, and from the code block into this paragraph.

## Test 6: Lists

- First item
- Second item
- Third item

Try highlighting "Second item" - the list marker shouldn't interfere. Then highlight from "Second item" through "Third item".

## Test 7: Edge Cases

Text at start of paragraph.
Text at end of paragraph.

Text
with
newlines
between
words.

## Expected Behavior

1. **Single occurrence**: Highlights immediately, without a page reload
2. **Multiple occurrences**: The occurrence you selected is the one highlighted
3. **Across formatting, list items and blocks**: Every selected piece is painted
4. **Overlapping highlights**: Both are painted; the overlap is darker
5. **Edits elsewhere in the file**: Highlights stay on their text
6. **Quoted text removed or reworded**: The highlight becomes stale - listed in the summary box and on the /highlights page, not painted inline
