/** The plan cards' own wording (button text, badge, order) — rendered on
 *  the pricing page (PricingPlans) and the welcome intake (WelcomePage).
 *  PRICES ARE NOT HERE: every price comes from the server's plan list
 *  (useAccountStatus.usePlanList).
 *  Lives outside the component file so both can import it without tripping
 *  fast-refresh. */
export type PricingPlan = 'programming' | 'engine' | 'all_access' | 'ai_research';
export type PricingInterval = 'monthly' | 'quarterly';
export interface PricingPlanRow {
  plan: PricingPlan; name: string;
  blurb: string; cta: string; feat: boolean; badge: string;
}
/** AI Research — the knowledge subscription (also included with All
 *  Access). Its price and the number of free research questions come from
 *  the server (usePlanList, account status limits). */
export const AI_RESEARCH_CHECKOUT = '/checkout?plan=ai_research&interval=monthly';

export const PLANS: PricingPlanRow[] = [
  { plan: 'programming', name: 'AI Programming', blurb: 'Individualized training built around your evaluation, goals, and progress.', cta: 'Choose Programming', feat: false, badge: '' },
  { plan: 'all_access', name: 'All Access', blurb: 'AI Programming + AI Year of the Engine + AI Research.', cta: 'Get All Access', feat: true, badge: 'Best Value' },
  { plan: 'engine', name: 'AI Year of the Engine', blurb: 'Our conditioning system, personalized to your fitness and goals.', cta: 'Choose Engine', feat: false, badge: '' },
];
