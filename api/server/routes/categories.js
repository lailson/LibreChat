const express = require('express');
const router = express.Router();
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

/** The Loja's virtual tabs: filtered views, not documents — never creatable. */
const RESERVED_VALUES = new Set(['all', 'promoted']);

/** Slugify a label into a tab value: lowercase, no diacritics, [a-z0-9-]. */
function slugifyValue(text) {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

router.get('/', requireJwtAuth, async (req, res) => {
  try {
    const categories = await db.getCategories();
    res.status(200).send(categories);
  } catch (error) {
    res.status(500).send({ message: 'Failed to retrieve categories', error: error.message });
  }
});

/** Admin creates a marketplace tab (TASK-346). Label is what the user typed;
 * value defaults to its slug and must not collide with an existing or
 * reserved tab. */
router.post(
  '/',
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  async (req, res) => {
    try {
      const { label, description } = req.body ?? {};
      if (typeof label !== 'string' || !label.trim()) {
        return res.status(400).send({ message: 'A tab name is required' });
      }
      let { value } = req.body ?? {};
      if (typeof value !== 'string' || !value.trim()) {
        value = slugifyValue(label);
      }
      value = value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,58}$/.test(value)) {
        return res.status(400).send({
          message: 'Tab value must be 1-59 chars of lowercase letters, digits and hyphens',
        });
      }
      if (RESERVED_VALUES.has(value)) {
        return res.status(409).send({ message: `'${value}' is reserved by the Loja` });
      }
      const existing = await db.findCategoryByValue(value);
      if (existing) {
        return res.status(409).send({ message: `A tab named '${value}' already exists` });
      }
      const all = await db.getAllCategories();
      const order =
        all.reduce((max, category) => Math.max(max, Number(category.order) || 0), -1) + 1;
      const category = await db.createCategory({
        value,
        label: label.trim(),
        description: typeof description === 'string' ? description.trim() : '',
        order,
        isActive: true,
        custom: true,
      });
      res.status(201).send(category);
    } catch (error) {
      res.status(500).send({ message: 'Failed to create the tab', error: error.message });
    }
  },
);

/** Admin edits a custom tab's name/description. Built-in tabs carry i18n
 * keys and a seeded order the platform owns — they are refused. */
router.patch(
  '/:value',
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  async (req, res) => {
    try {
      const category = await db.findCategoryByValue(req.params.value);
      if (!category) {
        return res.status(404).send({ message: 'Tab not found' });
      }
      if (!category.custom) {
        return res.status(403).send({ message: 'Built-in tabs are managed by the platform' });
      }
      const { label, description } = req.body ?? {};
      const update = {};
      if (label !== undefined) {
        if (typeof label !== 'string' || !label.trim()) {
          return res.status(400).send({ message: 'A tab name is required' });
        }
        update.label = label.trim();
      }
      if (description !== undefined) {
        if (typeof description !== 'string') {
          return res.status(400).send({ message: 'Description must be text' });
        }
        update.description = description.trim();
      }
      const updated = await db.updateCategory(req.params.value, update);
      res.status(200).send(updated);
    } catch (error) {
      res.status(500).send({ message: 'Failed to update the tab', error: error.message });
    }
  },
);

/** Admin removes a custom tab. One that still groups agents is refused — the
 * agents would fall out of every tab with no trace of where they went. */
router.delete(
  '/:value',
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  async (req, res) => {
    try {
      const category = await db.findCategoryByValue(req.params.value);
      if (!category) {
        return res.status(404).send({ message: 'Tab not found' });
      }
      if (!category.custom) {
        return res.status(403).send({ message: 'Built-in tabs are managed by the platform' });
      }
      const counts = await db.getCategoriesWithCounts();
      const count = counts.find((c) => c.value === req.params.value)?.agentCount ?? 0;
      if (count > 0) {
        return res.status(409).send({
          message: `This tab still groups ${count} agent(s) — move them to another tab first`,
        });
      }
      const deleted = await db.deleteCategory(req.params.value);
      if (!deleted) {
        return res.status(404).send({ message: 'Tab not found' });
      }
      res.status(200).send({ message: 'Tab deleted' });
    } catch (error) {
      res.status(500).send({ message: 'Failed to delete the tab', error: error.message });
    }
  },
);

module.exports = router;
