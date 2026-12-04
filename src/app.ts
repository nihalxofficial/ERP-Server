import express from "express";
import cors from "cors";
import errorHandler from "./middlewares/errorHandler";
import routes from "./routes";

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);
app.use(
  express.json({
    limit: "10mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody =
        buf.toString("utf8");
    },
  }),
);
app.use(express.urlencoded({ limit: "10mb", extended: true }));

app.get("/", (_req, res) => {
  res.json({ success: true, message: "ERP Server is running" });
});

app.use("/api", routes);
app.use(errorHandler);

export default app;
