// Plain-text recipe parser, used when the AI is unavailable.
const EMOJI_REGEX = /[\p{Extended_Pictographic}\uFE0F]/gu;
const HASHTAG_REGEX = /#[\p{L}\p{N}_-]+/gu;

const INGREDIENT_HEADINGS = ['ingredients', 'ingredient list'];
const INSTRUCTION_HEADINGS = ['instructions', 'instruction', 'directions', 'direction', 'method', 'methods', 'steps', 'step'];
const ALL_SECTION_HEADINGS = [...INGREDIENT_HEADINGS, ...INSTRUCTION_HEADINGS];
const SECTION_SPLIT_REGEX = /(?:^|\n)\s*((?:ingredients?|ingredient list|instructions?|directions?|steps?|method)(?:\s+[\w\s]+)?)\s*[:\-–—]*\s*/gi;
const LINE_BREAK_REGEX = /(?:\r\n|\r|\n)+/;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function normalizeLine(line) {
  return line
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

function captureSectionBlock(text, headings) {
  if (!text) return '';

  const headingsPattern = headings.map(escapeRegex).join('|');
  const allHeadingsPattern = ALL_SECTION_HEADINGS.map(escapeRegex).join('|');
  const sectionRegex = new RegExp(
    `(?:^|\\n)\\s*(?:${headingsPattern})(?:\\s+[^\\n]*)?\\s*[:\\-–—]?\\s*(?:\\n+|\\s+)([\\s\\S]*?)(?=\\n\\s*(?:${allHeadingsPattern})(?:\\s+[^\\n]*)?\\s*[:\\-–—]?\\s*|$)`,
    'i'
  );

  const match = sectionRegex.exec(text);
  if (!match || !match[1]) {
    return '';
  }

  return match[1];
}

function parseSectionLines(block) {
  if (!block) return [];

  return block
    .split(LINE_BREAK_REGEX)
    .map((line) => normalizeLine(line))
    .filter(Boolean);
}

function normalizeIngredientEntries(items) {
  if (!Array.isArray(items)) {
    if (!items) return [];
    if (typeof items === 'string') {
      return normalizeIngredientEntries(items.split(LINE_BREAK_REGEX));
    }
    return normalizeIngredientEntries([items]);
  }

  return items
    .map((item) => {
      if (!item) return null;
      if (typeof item === 'string') {
        const name = normalizeLine(item);
        return name ? { name } : null;
      }
      if (typeof item === 'object') {
        const name =
          normalizeLine(item.name || item.ingredient || item.item || '') ||
          normalizeLine(item.text || '');
        if (!name) return null;
        const quantity = normalizeLine(item.quantity || item.amount || '');
        const unit = normalizeLine(item.unit || item.measure || '');
        return {
          name,
          quantity,
          unit,
        };
      }
      const name = normalizeLine(String(item));
      return name ? { name } : null;
    })
    .filter(Boolean);
}

function normalizeStepEntries(items) {
  if (!items) return [];

  if (typeof items === 'string') {
    return items
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  if (!Array.isArray(items)) {
    return normalizeStepEntries([items]);
  }

  return items
    .map((item) => {
      if (!item) return '';
      if (typeof item === 'string') {
        return item.trim();
      }
      if (typeof item === 'object') {
        return (
          (item.step && String(item.step).trim()) ||
          (item.instruction && String(item.instruction).trim()) ||
          (item.text && String(item.text).trim()) ||
          ''
        );
      }
      return String(item).trim();
    })
    .filter(Boolean);
}

function splitSectionsLegacy(text) {
  if (!text) return null;

  const cleaned = text.replace(/\u00a0/g, ' ');
  const sections = [];

  let match;
  let lastIndex = 0;
  SECTION_SPLIT_REGEX.lastIndex = 0;

  while ((match = SECTION_SPLIT_REGEX.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      sections.push({
        heading: 'intro',
        content: cleaned.slice(lastIndex, match.index),
      });
    }
    const headingText = match[1] ? match[1].trim() : '';
    const canonicalHeading = headingText
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/\s*[:\-–—]*$/, '');
    lastIndex = SECTION_SPLIT_REGEX.lastIndex;

    const nextMatch = SECTION_SPLIT_REGEX.exec(cleaned);
    const sectionContent = cleaned.slice(
      lastIndex,
      nextMatch ? nextMatch.index : undefined
    );

    const existingSectionIndex = sections.findIndex(
      (section) => section.heading === canonicalHeading
    );

    if (existingSectionIndex !== -1) {
      sections[existingSectionIndex].content += `\n${sectionContent}`;
    } else {
      sections.push({
        heading: canonicalHeading,
        content: sectionContent,
      });
    }

    if (nextMatch) {
      SECTION_SPLIT_REGEX.lastIndex = nextMatch.index;
    }
  }

  const trailing = cleaned.slice(lastIndex).trim();
  if (trailing) {
    if (
      sections.length === 0 ||
      (sections[sections.length - 1].heading !== 'intro' &&
        !INGREDIENT_HEADINGS.some((h) =>
          sections[sections.length - 1].heading.includes(h)
        ) &&
        !INSTRUCTION_HEADINGS.some((h) =>
          sections[sections.length - 1].heading.includes(h)
        ))
    ) {
      sections.push({
        heading: 'outro',
        content: trailing,
      });
    } else {
      sections[sections.length - 1].content += `\n${trailing}`;
    }
  }

  return sections;
}

function extractSectionsFromText(rawText) {
  if (!rawText) return null;

  const normalized = rawText
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, ' ')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) return null;

  const ingredientsBlock = captureSectionBlock(normalized, INGREDIENT_HEADINGS);
  const instructionsBlock = captureSectionBlock(normalized, INSTRUCTION_HEADINGS);

  let ingredients = parseSectionLines(ingredientsBlock);
  let instructions = parseSectionLines(instructionsBlock);
  let description = normalized.split('\n')[0]?.trim() || '';

  if (ingredients.length === 0 || instructions.length === 0) {
    const legacySections = splitSectionsLegacy(normalized);
    if (Array.isArray(legacySections) && legacySections.length > 0) {
      const legacyResult = {
        ingredients: [],
        instructions: [],
        description: '',
      };

      legacySections.forEach((section) => {
        const lines = parseSectionLines(section.content);
        if (lines.length === 0) return;

        if (!legacyResult.description && section.heading === 'intro') {
          legacyResult.description = lines.join(' ');
        }

        if (INGREDIENT_HEADINGS.some((h) => section.heading.includes(h))) {
          legacyResult.ingredients.push(...lines);
        } else if (
          INSTRUCTION_HEADINGS.some((h) => section.heading.includes(h))
        ) {
          legacyResult.instructions.push(...lines);
        }
      });

      if (ingredients.length === 0) {
        ingredients = legacyResult.ingredients;
      }
      if (instructions.length === 0) {
        instructions = legacyResult.instructions;
      }
      if (!description && legacyResult.description) {
        description = legacyResult.description;
      }
    }
  }

  if (ingredients.length === 0 && instructions.length === 0) {
    return null;
  }

  return {
    ingredients,
    instructions,
    description,
  };
}

function extractSectionsBySimpleHeadings(rawText) {
  if (!rawText) return null;

  const normalized = rawText
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) return null;

  const upper = normalized.toUpperCase();
  const ingredientsIndex = upper.indexOf('INGREDIENTS');
  const instructionsIndex = upper.indexOf('INSTRUCTIONS');

  let ingredientsBlock = '';
  let instructionsBlock = '';

  if (ingredientsIndex !== -1) {
    const start = ingredientsIndex + 'INGREDIENTS'.length;
    let end = upper.length;
    if (instructionsIndex !== -1 && instructionsIndex > ingredientsIndex) {
      end = instructionsIndex;
    }
    ingredientsBlock = normalized.slice(start, end);
  }

  if (instructionsIndex !== -1) {
    const start = instructionsIndex + 'INSTRUCTIONS'.length;
    let end = upper.length;
    const notesIndex = upper.indexOf('NOTES', start);
    if (notesIndex !== -1) {
      end = notesIndex;
    } else {
      const nextIngredientsIndex = upper.indexOf('INGREDIENTS', start);
      if (nextIngredientsIndex !== -1) {
        end = Math.min(end, nextIngredientsIndex);
      }
    }
    instructionsBlock = normalized.slice(start, end);
  }

  const ingredients = parseSectionLines(ingredientsBlock);
  const instructions = parseSectionLines(instructionsBlock);
  const description = normalized.split('\n')[0]?.trim() || '';

  if (ingredients.length === 0 && instructions.length === 0) {
    return null;
  }

  return {
    ingredients,
    instructions,
    description,
  };
}

function sanitizeString(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(EMOJI_REGEX, '')
    .replace(HASHTAG_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeIngredientList(entries) {
  return normalizeIngredientEntries(entries)
    .map((entry) => ({
      name: sanitizeString(entry.name || ''),
      quantity: sanitizeString(entry.quantity || ''),
      unit: sanitizeString(entry.unit || ''),
    }))
    .filter((entry) => entry.name);
}

function sanitizeStepList(items) {
  return normalizeStepEntries(items)
    .map((step) => sanitizeString(step))
    .filter(Boolean);
}

// Finds "Ingredients:" / "Instructions:" sections. Returns null when there are none.
function parseCaption(text) {
  const sections = extractSectionsFromText(text) || extractSectionsBySimpleHeadings(text);
  return sections && {
    ingredients: sanitizeIngredientList(sections.ingredients),
    steps: sanitizeStepList(sections.instructions),
  };
}

module.exports = { parseCaption, sanitizeString, sanitizeIngredientList, sanitizeStepList };
