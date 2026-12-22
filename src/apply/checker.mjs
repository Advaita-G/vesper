import { cleanText, loadPrompt } from '../profile/resume.mjs';
import { checkClaims, sortAnswers } from './claims.mjs';
import { applicationInput, formProblems } from './writer.mjs';

function readProblem(raw) {
  const problem = { text: cleanText(raw?.text), why: cleanText(raw?.why) };
  if (!problem.why) throw new Error('the AI listed a problem without a reason');
  return problem;
}

/** The model's findings. A verdict that does not match its own list is not a pass. */
function readFindings(reply) {
  if (reply?.hold) throw new Error(`the AI cannot be used now: ${reply.hold}`);
  if (typeof reply?.pass !== 'boolean' || !Array.isArray(reply.problems)) throw new Error('the AI gave no answer that could be read');
  const problems = reply.problems.map(readProblem);
  if (!reply.pass && problems.length === 0) throw new Error('the AI refused the application without a reason');
  return problems;
}

async function askChecker({ job, draft, facts, proof, ask }) {
  try {
    const { email, answers, claims } = draft;
    const reply = await ask(await loadPrompt('check-application'), {
      ...applicationInput({ job, facts, proof }), draft: { email, answers, claims },
    });
    return { problems: readFindings(reply), failed: false };
  } catch (error) {
    return { problems: [{ text: '', why: `The second check could not finish: ${error?.message ?? error}.` }], failed: true };
  }
}

/**
 * Try to prove an application wrong: first with plain code, then with a model that never saw it being written.
 * Returns the Check shape { ok, problems } and three more fields:
 * questions the person must answer, the draft without the answers they replace, and failed,
 * which is true when the model check did not finish. A redraft does not help then.
 */
export async function checkApplication({ job, draft, facts, proof, ask, fields }) {
  const { problems: byCode, questions } = checkClaims({ draft, facts, proof, job, fields });
  const { answers } = sortAnswers({ draft, facts, job, fields });
  const kept = { ...draft, answers };
  const byForm = formProblems({ draft: kept, job, facts, proof });
  const { problems: byModel, failed } = await askChecker({ job, draft: kept, facts, proof, ask });
  const problems = [...byCode, ...byForm, ...byModel];
  return { ok: problems.length === 0, problems, questions, draft: kept, failed };
}
