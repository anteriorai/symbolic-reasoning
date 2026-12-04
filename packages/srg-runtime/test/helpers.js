import { compile } from '@anteriorai/srg-compiler';

export const LOAN_POLICY = `
predicate has_good_credit:   "Does the applicant have a credit score of 700 or above?"
predicate has_stable_income: "Does the applicant have stable employment for at least 2 years?"
predicate has_low_dti:       "Is the applicant's debt-to-income ratio below 43%?"
predicate has_down_payment:  "Has the applicant provided at least 20% down payment?"

outcome approved:      "Loan Approved"
outcome denied:        "Loan Denied"
outcome manual_review: "Sent to Manual Review"

define core_eligible: all(has_good_credit, has_stable_income, has_low_dti)

path approve: all(core_eligible, has_down_payment) => approved
path review:  all(core_eligible, not(has_down_payment)) => manual_review
path deny:    not(core_eligible) => denied
`;

export const loanPolicy = () => compile(LOAN_POLICY);

/** An oracle answering every requested predicate from fixed verdicts. */
export const oracleFrom = verdicts => request =>
  Object.fromEntries(
    request.predicate_requests.map(({ predicate }) => [
      predicate.id,
      { is_met: verdicts[predicate.id], reasoning: `${predicate.id} is ${verdicts[predicate.id]}` },
    ]),
  );

export const answer = (is_met, reasoning = 'because') => ({ is_met, reasoning });
