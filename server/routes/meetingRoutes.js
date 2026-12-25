import { waiting } from "../services/admission.js";
import express from "express";
import { correctParticipation, createMeeting, getMeeting, getMeetingStats, getParticipation, getSessionDetails, getUserSession } from "../controllers/meetingController.js";
import { protect } from "../middleware/auth.js";

const meetingRouter = express.Router();

meetingRouter.post("/", protect, createMeeting);
meetingRouter.get("/stats", protect, getMeetingStats);
meetingRouter.get("/sessions", protect, getUserSession);
meetingRouter.get("/sessions/:id", protect, getSessionDetails);
meetingRouter.get("/sessions/:id/participation", protect, getParticipation);
meetingRouter.post("/sessions/:id/participation", protect, correctParticipation);
meetingRouter.post("/:meetingId/waiting", protect, waiting);
meetingRouter.get("/:meetingId", protect, getMeeting);

export default meetingRouter;
