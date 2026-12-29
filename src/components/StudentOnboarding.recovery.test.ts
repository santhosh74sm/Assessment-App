import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postcss from 'postcss';

test('onboarding renders four steps and Talent finishes with a check icon', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./StudentOnboarding.css', import.meta.url), 'utf8');
  assert.match(source, /const steps = \['Welcome', 'Avatar', 'Birthday', 'Talent'\]/);
  assert.match(source, /Step \{step \+ 1\} of 4/);
  assert.match(css, /\.student-onboarding-progress ol \{[^}]*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(source, /step === 3 \? 'Finish' : 'Continue'/);
  assert.match(source, /step === 3 \? <Check size=\{20\} aria-hidden="true" \/> : <ArrowRight/);
  assert.doesNotMatch(source, /readyArt|step === 4|Step \{step \+ 1\} of 5/);
  assert.match(css, /@media \(max-width: 800px\)/);
  assert.match(css, /@media \(max-width: 520px\)/);
  assert.match(css, /student-onboarding\[data-theme='dark'\]/);
});

test('all navigation and auto-save paths settle draft errors without advancing', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  assert.match(source, /writeId: createSecureUuid\(\)/);
  assert.match(source, /runDraftSaveSafely\(async \(\) => \{[\s\S]*?\}, showRecoverableSaveError\)/);
  assert.match(source, /showRecoverableSaveError[\s\S]*?setSaveStatus\('error'\)/);
  assert.match(source, /if \(await saveDraft\(snapshot\(next, birthday\)\) && mounted\.current\) \{[\s\S]*?setStep\(next\)/);
  assert.match(source, /if \(!await saveDraft\(snapshot\(\)\)\) return;/);
  assert.match(source, /catch \(error\) \{ showRecoverableSaveError\(error\); \}[\s\S]*?finally \{ endNavigation\(\); \}/);
  assert.match(source, /catch \(error\) \{ showRecoverableSaveError\(error\); \}[\s\S]*?finally \{ autosaveRunning\.current = false/);
  assert.match(source, /retryPending\.current = false;[\s\S]*?setRetryBusy\(false\)/);
  assert.match(source, /onClick=\{\(\) => void go\(step - 1, dateOfBirth, 'back'\)\}/);
  assert.match(source, /onClick=\{\(\) => void go\(3, '', 'skip'\)\}/);
  assert.match(source, /step === 3 \? void finish\(\) : void go\(step \+ 1/);
});

test('recoverable draft error keeps Retry beside its message', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('<div role="alert" className="student-onboarding-save-recovery">');
  const end = source.indexOf("{visibleRecovery === 'conflict'", start);
  assert.ok(start >= 0 && end > start);
  const recovery = source.slice(start, end);
  assert.match(recovery, /role="alert"/);
  assert.match(recovery, /\{error\}/);
  assert.match(recovery, /<CircleAlert/);
  assert.match(recovery, /<RefreshCw/);
  assert.match(recovery, /Save status unconfirmed/);
  assert.match(recovery, /onClick=\{retrySave\}/);
  assert.match(recovery, /Retry Save/);
  assert.match(recovery, /disabled=\{retryBusy \|\| busy\}/);
});

test('common recovery slot preserves panel styles on mobile and in both themes', () => {
  const css = postcss.parse(readFileSync(new URL('./StudentOnboarding.css', import.meta.url), 'utf8'));
  let slotMargin: string | undefined;
  let slotWidth: string | undefined;
  let resetMargins = false;
  let recoveryDisplay: string | undefined;
  let lightBackground: string | undefined;
  let darkBackground: string | undefined;
  let retryBackground: string | undefined;
  let retryColor: string | undefined;
  let retryRadius: string | undefined;
  let retryMargin: string | undefined;
  css.walkRules((rule) => {
    if (rule.parent?.type === 'root') {
      if (rule.selector === '.student-onboarding-recovery-slot') rule.walkDecls((decl) => { if (decl.prop === 'margin') slotMargin = decl.value; if (decl.prop === 'width') slotWidth = decl.value; });
      if (rule.selector === '.student-onboarding-recovery-slot .student-onboarding-save-recovery, .student-onboarding-recovery-slot .student-onboarding-conflict-recovery') rule.walkDecls('margin-top', (decl) => { resetMargins = decl.value === '0'; });
      if (rule.selector === '.student-onboarding-save-recovery') rule.walkDecls((decl) => { if (decl.prop === 'display') recoveryDisplay = decl.value; if (decl.prop === 'background') lightBackground = decl.value; });
      if (rule.selector === ".student-onboarding[data-theme='dark'] .student-onboarding-save-recovery") rule.walkDecls('background', (decl) => { darkBackground = decl.value; });
      if (rule.selector === '.student-onboarding-save-recovery button') rule.walkDecls((decl) => { if (decl.prop === 'background') retryBackground = decl.value; if (decl.prop === 'color') retryColor = decl.value; if (decl.prop === 'border-radius') retryRadius = decl.value; if (decl.prop === 'margin') retryMargin = decl.value; });
    }
  });
  assert.equal(slotMargin, '1rem auto');
  assert.equal(slotWidth, 'min(100%, 1240px)');
  assert.equal(resetMargins, true);
  assert.equal(recoveryDisplay, 'flex');
  assert.ok(lightBackground && darkBackground && lightBackground !== darkBackground);
  assert.equal(retryBackground, '#ad1e33');
  assert.equal(retryColor, '#fff');
  assert.equal(retryRadius, '999px');
  assert.equal(retryMargin, '.7rem auto 0');
  assert.doesNotMatch(css.toString(), /\.student-onboarding(?:\[data-theme='(?:dark|light)'\])? \.student-onboarding-save-recovery\s*\{[^}]*display:\s*none/);
});

test('assessment recovery uses the shared panel only on Talent while Finish stays gated', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /student-onboarding-assessment-alert/);
  assert.match(source, /onboardingRecoveryPanel\(step, assessmentCheckFailed, saveStatus, !!draftConflict\)/);
  assert.match(source, /visibleRecovery === 'assessment'[\s\S]*?student-onboarding-assessment-recovery[\s\S]*?onClick=\{onRetryAssessments\}/);
  assert.match(source, /!assessmentReady && step === 3/);
  assert.match(source, /if \(busyRef\.current \|\| !assessmentReady\) return/);
  const assessment = source.indexOf('className="student-onboarding-save-recovery student-onboarding-assessment-recovery"');
  const stage = source.indexOf('student-onboarding-stage', assessment);
  assert.ok(assessment > 0 && stage > assessment);
});

test('all recovery types use one conditional slot after progress and scroll only on a new offscreen panel', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  const header = source.indexOf('<header className="student-onboarding-topbar">');
  const progress = source.indexOf('<nav className="student-onboarding-progress"');
  const slot = source.indexOf("{visibleRecovery !== 'none' && <div ref={recoveryRef} className=\"student-onboarding-recovery-slot\">");
  const stage = source.indexOf('student-onboarding-stage', slot);
  const navigation = source.indexOf('<div className="student-onboarding-navigation">', stage);
  assert.ok(header >= 0 && header < progress && progress < slot && slot < stage && stage < navigation);
  assert.match(source.slice(slot, stage), /visibleRecovery === 'draft'[\s\S]*visibleRecovery === 'conflict'[\s\S]*visibleRecovery === 'assessment'/);
  assert.match(source, /if \(visibleRecovery === 'none'\) \{[\s\S]*?lastVisibleRecovery\.current === 'assessment' && \(assessmentReady \|\| step !== 3\)/);
  assert.match(source, /lastVisibleRecovery\.current === 'draft' && saveStatus === 'idle' && !busy && !retryBusy/);
  assert.match(source, /if \(lastVisibleRecovery\.current === visibleRecovery\) return;/);
  assert.match(source, /bounds\.top < 0 \|\| bounds\.bottom > window\.innerHeight/);
  assert.match(source, /scrollIntoView\(\{ block: 'nearest', behavior: window\.matchMedia\?\./);
});

test('concurrent-tab conflict offers the existing two actions in an amber panel above navigation', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('className="student-onboarding-conflict-recovery"');
  const stage = source.indexOf('student-onboarding-stage', start);
  assert.ok(start > 0 && stage > start);
  const panel = source.slice(start, stage);
  assert.match(panel, /<TriangleAlert/);
  assert.match(panel, /Progress changed in another tab/);
  assert.match(panel, /Your choices are still here\. Choose which progress you want to keep\./);
  assert.match(panel, /student-onboarding-conflict-actions/);
  assert.match(panel, /student-onboarding-conflict-saved" onClick=\{useLatestDraft\}><RefreshCw[^>]*>Use Saved Progress/);
  assert.match(panel, /student-onboarding-conflict-local" onClick=\{keepMyChoices\}><Check[^>]*>Keep My Choices/);

  const css = postcss.parse(readFileSync(new URL('./StudentOnboarding.css', import.meta.url), 'utf8'));
  const values = new Map<string, Map<string, string>>();
  css.walkRules((rule) => {
    const declarations = new Map<string, string>();
    rule.walkDecls((decl) => { declarations.set(decl.prop, decl.value); });
    if (rule.parent?.type === 'root') values.set(rule.selector, declarations);
  });
  const get = (selector: string, property: string) => values.get(selector)?.get(property);
  assert.equal(get('.student-onboarding-conflict-actions', 'grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(get('.student-onboarding-conflict-actions button', 'width'), '100%');
  assert.equal(get('.student-onboarding-conflict-actions button', 'border-radius'), '999px');
  assert.equal(get('.student-onboarding-conflict-saved', 'color'), '#fff');
  assert.equal(get('.student-onboarding-conflict-recovery', 'background'), '#fff7e9');
  assert.equal(get(".student-onboarding[data-theme='dark'] .student-onboarding-conflict-recovery", 'background'), '#342414');
  assert.equal(get(".student-onboarding[data-theme='dark'] .student-onboarding-conflict-saved", 'background'), '#f2b64c');
  const luminance = (hex: string) => {
    const rgb = hex.match(/\w\w/g)!.map((channel) => parseInt(channel, 16) / 255).map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  };
  const contrast = (a: string, b: string) => { const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (light + .05) / (dark + .05); };
  assert.ok(contrast('#ffffff', get('.student-onboarding-conflict-saved', 'background')!) >= 4.5);
  assert.ok(contrast(get(".student-onboarding[data-theme='dark'] .student-onboarding-conflict-saved", 'color')!, get(".student-onboarding[data-theme='dark'] .student-onboarding-conflict-saved", 'background')!) >= 4.5);
});

test('background saves stay out of layout and navigation feedback is delayed inside stable buttons', () => {
  const source = readFileSync(new URL('./StudentOnboarding.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./StudentOnboarding.css', import.meta.url), 'utf8');
  assert.match(source, /step === 0 && !persistedSnapshot\.current && !next\.gender && !next\.dateOfBirth && !next\.selectedTalents\.length && !next\.customTalents\.length\) return/);
  assert.match(source, /setTimeout\(\(\) => \{ autosaveTimer\.current = null;[\s\S]*?\}, 500\)/);
  assert.match(source, /if \(busyRef\.current \|\| restoreStatus !== 'ready'\) return/);
  assert.match(source, /navigationEpoch\.current\+\+;[\s\S]*?queuedAutosave\.current = null;[\s\S]*?beginNavigation\(action\)/);
  assert.match(source, /navigationFeedbackTimer\.current = setTimeout\([\s\S]*?setLoadingAction\(action\);[\s\S]*?\}, 250\)/);
  assert.match(source, /finally \{ endNavigation\(\); \}/);
  assert.match(source, /role="status" aria-live="polite">\{saveStatus === 'saving' \? 'Saving progress' : ''\}/);
  assert.doesNotMatch(source, /<p role="status">Saving progress/);
  assert.doesNotMatch(source, /\{busy \? 'Saving…'/);
  assert.match(source, /student-onboarding-nav-content\$\{loadingAction === 'primary' \? ' is-loading' : ''\}/);
  assert.match(css, /\.student-onboarding-save-status \{[^}]*position: absolute; width: 1px; height: 1px/);
  assert.match(css, /\.student-onboarding-nav-content\.is-loading \{ visibility: hidden; \}/);
  assert.match(css, /\.student-onboarding-nav-spinner \{ position: absolute;/);
});
