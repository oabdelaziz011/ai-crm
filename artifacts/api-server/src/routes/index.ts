import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import authRouter from "./auth.js";
import firstPartyAuthRouter from "./first-party-auth.js";
import contaboDataRouter from "./contabo-data.js";
import contaboStorageRouter from "./contabo-storage.js";
import contaboRealtimeRouter from "./contabo-realtime.js";
import contaboFunctionsRouter from "./contabo-functions.js";
import emailRouter from "./email.js";
import whatsappRouter from "./whatsapp.js";
import whatsappEmbeddedSignupRouter from "./whatsapp-embedded-signup.js";
import whatsappEvolutionRouter from "./whatsapp-evolution.js";
import whatsappOnboardingRouter from "./whatsapp-onboarding.js";
import appointmentRemindersRouter from "./appointment-reminders.js";
import instagramRouter from "./instagram.js";
import messengerRouter from "./messenger.js";
import metaPagesOauthRouter from "./meta-pages-oauth.js";
import metaInstagramLoginOauthRouter from "./meta-instagram-login-oauth.js";
import metaMessengerLoginOauthRouter from "./meta-messenger-login-oauth.js";
import channelAiAssignmentRouter from "./channel-ai-assignment.js";
import smsRouter from "./sms.js";
import emailChannelRouter from "./email-channel.js";
import emailMailboxProviderRouter from "./email-mailbox-provider.js";
import emailAiDraftRouter from "./email-ai-draft.js";
import emailMessageTranslateRouter from "./email-message-translate.js";
import emailComposeSessionRouter from "./email-compose-session.js";
import emailWorkspaceChannelRouter from "./email-workspace-channel.js";
import ticketResolutionAiDraftRouter from "./ticket-resolution-ai-draft.js";
import omnichannelRouter from "./omnichannel.js";
import v1Router from "./v1/index.js";
import internalBillingRouter from "./internal-billing.js";
import billingSaasRouter from "./billing-saas.js";
import platformAiRouter from "./platform-ai.js";
import quotesSendRouter from "./quotes-send.js";
import salesFollowUpStatusRouter from "./sales-follow-up-status.js";
import salesFollowUpApprovalRouter from "./sales-follow-up-approval.js";
import salesCompleteDemoRouter from "./sales-complete-demo.js";
import productDemosRouter from "./product-demos.js";
import customerImportRouter from "./customer-import.js";
import mobileSessionRouter from "./mobile-session.js";
import mobileRecordsRouter from "./mobile-records.js";
import restaurantPaymentsRouter from "./restaurant-payments.js";
import companyPaymentsRouter from "./company-payments.js";
import restaurantOrderStatusRouter from "./restaurant-order-status.js";
import restaurantDeliveryRoutingRouter from "./restaurant-delivery-routing.js";
import restaurantNotificationTemplatesRouter from "./restaurant-notification-templates.js";
import mapTilesRouter from "./map-tiles.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(mapTilesRouter);
// Meta Login OAuth callbacks are browser redirects from Instagram/Facebook with no
// session cookie/Bearer. Mount them before any root-mounted router that registers
// global requireSupabaseAuth / requireCompanyScope — those stacks otherwise run for
// every unmatched path and return 401 before the public callback handlers.
router.use(metaInstagramLoginOauthRouter);
router.use(metaMessengerLoginOauthRouter);
router.use(customerImportRouter);
router.use(salesFollowUpStatusRouter);
router.use(salesFollowUpApprovalRouter);
router.use(salesCompleteDemoRouter);
router.use(productDemosRouter);
router.use(authRouter);
router.use(firstPartyAuthRouter);
router.use(contaboDataRouter);
router.use(contaboStorageRouter);
router.use(contaboRealtimeRouter);
router.use(contaboFunctionsRouter);
router.use(mobileSessionRouter);
router.use(mobileRecordsRouter);
// Authenticates itself and takes the company from the session, so it sits before
// the routers that require a companyId in the request.
router.use(restaurantPaymentsRouter);
router.use(companyPaymentsRouter);
router.use(restaurantOrderStatusRouter);
router.use(restaurantDeliveryRoutingRouter);
router.use(restaurantNotificationTemplatesRouter);
// Mount before channel routers that apply global requireCompanyScope — those
// middleware stacks run for every unmatched request and would reject checkout
// bodies that intentionally omit companyId (JWT company is authoritative).
router.use("/billing/saas", billingSaasRouter);
router.use("/internal/billing", internalBillingRouter);
router.use("/quotes", quotesSendRouter);
router.use(emailRouter);
router.use(whatsappRouter);
router.use(whatsappEmbeddedSignupRouter);
router.use(whatsappEvolutionRouter);
router.use(whatsappOnboardingRouter);
router.use(appointmentRemindersRouter);
router.use(instagramRouter);
router.use(messengerRouter);
router.use(channelAiAssignmentRouter);
router.use(metaPagesOauthRouter);
router.use(smsRouter);
router.use(emailChannelRouter);
router.use(emailMailboxProviderRouter);
router.use(emailAiDraftRouter);
router.use(emailMessageTranslateRouter);
router.use(emailComposeSessionRouter);
router.use(emailWorkspaceChannelRouter);
router.use(ticketResolutionAiDraftRouter);
router.use(omnichannelRouter);
router.use("/platform-ai", platformAiRouter);
router.use("/v1", v1Router);

export default router;
