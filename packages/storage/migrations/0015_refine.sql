ALTER TABLE code_questions DROP CONSTRAINT code_questions_phase_check,
 ADD CONSTRAINT code_questions_phase_check CHECK (phase IN ('plan','refine','report'));
