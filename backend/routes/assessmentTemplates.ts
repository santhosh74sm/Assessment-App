import express from 'express';
import mongoose from 'mongoose';
import { AssessmentTemplateModel, QuestionGroupModel, QuestionModel } from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { internalHttpError, HttpError } from '../errors/httpError.ts';
import type { ApiSuccessResponse } from '../../shared/types/api.ts';

interface AssessmentTemplateRouteHelpers {
  parseJson2MiB: express.RequestHandler;
  formatDoc: <T = any>(doc: unknown) => T;
  formatDocs: <T = any>(docs: unknown) => T[];
  escapeRegExp: (value: string) => string;
}

export function createAssessmentTemplateRouter({
  parseJson2MiB,
  formatDoc,
  formatDocs,
  escapeRegExp,
}: AssessmentTemplateRouteHelpers) {
  const router = express.Router();

  // List all templates
  router.get('/templates', authenticate, requireRole('super_admin'), async (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const templates = await AssessmentTemplateModel.find().sort({ createdAt: -1 });
      const response: ApiSuccessResponse<unknown[]> = { data: formatDocs(templates) };
      return res.json(response);
    } catch (err: any) {
      return next(internalHttpError('Failed to fetch templates', 'TEMPLATE_LIST_FAILED', err));
    }
  });

  // Create a new template
  router.post('/templates', authenticate, requireRole('super_admin'), parseJson2MiB, async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const {
        name,
        publishMode,
        selectedQuestionIds = [],
        randomSelectedDifficulties = [],
        shuffleQuestions = false,
        randomCount = 5,
        targets = [],
      } = req.body;

      const trimmedName = (name || '').trim();
      if (!trimmedName) {
        return res.status(400).json({ error: 'Template Name is required.' });
      }

      // Check duplicate template name (case-insensitive)
      const existing = await AssessmentTemplateModel.findOne({
        name: { $regex: new RegExp(`^${escapeRegExp(trimmedName)}$`, 'i') },
      });

      if (existing) {
        return res.status(400).json({
          error: `A template named '${trimmedName}' already exists. Please choose a different unique name.`,
        });
      }

      if (!publishMode || !['Selected Questions', 'Random Questions'].includes(publishMode)) {
        return res.status(400).json({ error: 'Valid Publish Mode is required.' });
      }

      if (!Array.isArray(selectedQuestionIds) || !Array.isArray(randomSelectedDifficulties)) {
        return res.status(400).json({ error: 'Question IDs and group/difficulty selections must be arrays.' });
      }
      if (!Number.isSafeInteger(randomCount) || randomCount < 1) {
        return res.status(400).json({ error: 'Random question count must be a positive integer.' });
      }

      if (publishMode === 'Selected Questions' && selectedQuestionIds.length === 0) {
        return res.status(400).json({ error: 'Please select at least 1 question before saving the template.' });
      }

      if (publishMode === 'Random Questions') {
        if (selectedQuestionIds.length === 0 && randomSelectedDifficulties.length === 0) {
          return res.status(400).json({ error: 'Please select at least 1 Group and Difficulty for Random Questions mode.' });
        }
      }

      const questionIds = new Set<string>();
      for (const id of selectedQuestionIds) {
        if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id.trim())) {
          return res.status(400).json({ error: 'Invalid question ID in template selection.' });
        }
        const canonical = id.trim().toLowerCase();
        if (questionIds.has(canonical)) {
          return res.status(400).json({ error: 'Duplicate question ID in template selection.' });
        }
        questionIds.add(canonical);
      }
      const groups = new Set<string>();
      const difficultyKeys = new Set<string>();
      for (const key of randomSelectedDifficulties) {
        const match = typeof key === 'string' && /^(.+)::(Easy|Medium|Hard)$/.exec(key);
        if (!match || !match[1].trim() || difficultyKeys.has(key)) {
          return res.status(400).json({ error: 'Invalid or duplicate group/difficulty selection.' });
        }
        groups.add(match[1]);
        difficultyKeys.add(key);
      }
      if (questionIds.size && await QuestionModel.countDocuments({ _id: { $in: [...questionIds] } }) !== questionIds.size) {
        return res.status(400).json({ error: 'A selected question no longer exists.' });
      }
      if (groups.size && await QuestionGroupModel.countDocuments({ name: { $in: [...groups] } }) !== groups.size) {
        return res.status(400).json({ error: 'A selected question group no longer exists.' });
      }

      const cleanTargets = Array.isArray(targets)
        ? targets.map((t: any, idx: number) => ({
            id: t.id || `target-${Date.now()}-${idx}`,
            selectedSchoolIds: Array.isArray(t.selectedSchoolIds) ? t.selectedSchoolIds : ['ALL'],
            selectedClasses: Array.isArray(t.selectedClasses) ? t.selectedClasses : ['ALL'],
            selectedSections: Array.isArray(t.selectedSections) ? t.selectedSections : [],
            selectedStudentIds: Array.isArray(t.selectedStudentIds) ? t.selectedStudentIds : [],
          }))
        : [];

      const newTemplate = await AssessmentTemplateModel.create({
        name: trimmedName,
        publishMode,
        selectedQuestionIds: [...questionIds],
        randomSelectedDifficulties: [...difficultyKeys],
        shuffleQuestions: Boolean(shuffleQuestions),
        randomCount,
        targets: cleanTargets,
        createdBy: req.user?.username || 'san',
      });

      return res.status(201).json({
        message: `Template '${trimmedName}' saved successfully.`,
        template: formatDoc(newTemplate),
      });
    } catch (err: any) {
      if (err.code === 11000) {
        return next(new HttpError({ status: 400, code: 'TEMPLATE_DUPLICATE', message: 'A template with this name already exists. Please choose a unique name.', cause: err }));
      }
      return next(internalHttpError('Failed to save template', 'TEMPLATE_SAVE_FAILED', err));
    }
  });

  // Delete a template
  router.delete('/templates/:id', authenticate, requireRole('super_admin'), async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const { id } = req.params;
      let deleted = null;
      if (mongoose.Types.ObjectId.isValid(id)) {
        deleted = await AssessmentTemplateModel.findByIdAndDelete(id);
      }
      if (!deleted) {
        deleted = await AssessmentTemplateModel.findOneAndDelete({ name: id });
      }
      if (!deleted) {
        return res.status(404).json({ error: 'Template not found' });
      }
      return res.json({ message: 'Template deleted successfully' });
    } catch (err: any) {
      return next(internalHttpError('Failed to delete template', 'TEMPLATE_DELETE_FAILED', err));
    }
  });

  return router;
}
