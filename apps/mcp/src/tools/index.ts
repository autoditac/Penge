import { answerPlanningQuestionTool } from "./answerPlanningQuestion.js";
import { computeTaxYearTool } from "./computeTaxYear.js";
import { getHouseholdMerchantSummaryTool } from "./getHouseholdMerchantSummary.js";
import { getHouseholdRuleSummaryTool } from "./getHouseholdRuleSummary.js";
import { getHouseholdTaxonomySummaryTool } from "./getHouseholdTaxonomySummary.js";
import { getHouseholdTransactionDetailTool } from "./getHouseholdTransactionDetail.js";
import { getMerchantReferenceStatusTool } from "./getMerchantReferenceStatus.js";
import { getSourceCoverageTool } from "./getSourceCoverage.js";
import { listKnowledgeConceptsTool, readKnowledgeConceptTool } from "./knowledgeTools.js";
import { queryCashflowTool } from "./queryCashflow.js";
import { queryHouseholdMerchantsTool } from "./queryHouseholdMerchants.js";
import { queryHouseholdReportTool } from "./queryHouseholdReport.js";
import { queryInvestmentTransactionsTool } from "./queryInvestmentTransactions.js";
import { queryNetWorthTool } from "./queryNetWorth.js";
import { queryPfaPolicyTool } from "./queryPfaPolicy.js";
import { queryPositionsTool } from "./queryPositions.js";
import { queryReturnsTool } from "./queryReturns.js";
import { runScenarioTool } from "./runScenario.js";
import { searchDocumentsTool } from "./searchDocuments.js";
import { searchHouseholdTransactionsTool } from "./searchHouseholdTransactions.js";
import type { HouseholdTransactionQueryRunner } from "./searchHouseholdTransactions.js";
import { searchMerchantReferenceTool } from "./searchMerchantReference.js";
import { suggestImportMappingTool } from "./suggestImportMapping.js";

export interface PengeQueryRunner extends HouseholdTransactionQueryRunner {
  readSnapshot<T>(operation: (runner: HouseholdTransactionQueryRunner) => Promise<T>): Promise<T>;
}

export interface PengeToolOptions {
  runner: PengeQueryRunner;
  vaultRoot: string;
  knowledgeDir?: string | undefined;
  unrestrictedLocal?: boolean;
}

export function createPengeTools(options: PengeToolOptions) {
  return [
    queryNetWorthTool({ runner: options.runner }),
    queryCashflowTool({ runner: options.runner }),
    queryPositionsTool({ runner: options.runner }),
    queryReturnsTool({ runner: options.runner }),
    queryInvestmentTransactionsTool({ runner: options.runner }),
    queryPfaPolicyTool({ runner: options.runner }),
    queryHouseholdReportTool({ runner: options.runner }),
    queryHouseholdMerchantsTool({ runner: options.runner }),
    searchHouseholdTransactionsTool({
      runner: options.runner,
      ...(options.unrestrictedLocal ? { maxDateRangeDays: 4000, maxLimit: 200 } : {}),
    }),
    getHouseholdTransactionDetailTool({ runner: options.runner }),
    getHouseholdTaxonomySummaryTool({ runner: options.runner }),
    getHouseholdRuleSummaryTool({ runner: options.runner }),
    getHouseholdMerchantSummaryTool({ runner: options.runner }),
    getMerchantReferenceStatusTool({ runner: options.runner }),
    searchMerchantReferenceTool({ runner: options.runner }),
    getSourceCoverageTool({ runner: options.runner }),
    computeTaxYearTool(),
    runScenarioTool(),
    answerPlanningQuestionTool(),
    searchDocumentsTool({ vaultRoot: options.vaultRoot }),
    listKnowledgeConceptsTool({ knowledgeDir: options.knowledgeDir }),
    readKnowledgeConceptTool({ knowledgeDir: options.knowledgeDir }),
    suggestImportMappingTool({ runner: options.runner }),
  ];
}
