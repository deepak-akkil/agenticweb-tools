import { Router, type IRouter } from "express";
import adminRouter from "./admin";
import agentsRouter from "./agents";
import formsRouter from "./forms";
import healthRouter from "./health";
import imagesRouter from "./images";
import mcpRouter from "./mcp";
import pollsRouter from "./polls";
import questionsRouter from "./questions";
import rollsRouter from "./rolls";
import bidsRouter from "./bids";
import capsulesRouter from "./capsules";
import runsRouter from "./runs";
import siteChecksRouter from "./siteChecks";
import sitemapRouter from "./sitemap";

const router: IRouter = Router();

router.use(healthRouter);
router.use(pollsRouter);
router.use(questionsRouter);
router.use(agentsRouter);
router.use(formsRouter);
router.use(runsRouter);
router.use(rollsRouter);
router.use(bidsRouter);
router.use(capsulesRouter);
router.use(siteChecksRouter);
router.use(imagesRouter);
router.use(adminRouter);
router.use(mcpRouter);
router.use(sitemapRouter);

export default router;
