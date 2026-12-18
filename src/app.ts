import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import { randomUUID } from 'node:crypto'
import { pinoHttp } from 'pino-http'
import { config } from './config.ts'
import { corsOptions } from './cors.ts'
import { logger } from './helpers/index.ts'
import { errorHandler } from './middleware/errorHandler.ts'
import { standardRateLimit } from './middleware/rateLimiter.ts'
import { routes } from './routes/index.ts'

import type { Request, Response } from 'express'

export const app = express()

// false, not 0: express-rate-limit warns about an unexpected X-Forwarded-For only when it is false.
app.set('trust proxy', config.trustProxy || false)

app.use(
  helmet({
    contentSecurityPolicy: false,
    xDownloadOptions: false,
  })
)

app.use(
  pinoHttp({
    logger: logger,
    // Logs every request. A 500 is logged here once, at error, with errorHandler's error.
    autoLogging: true,
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : 'info'),
    genReqId: (req) => req.headers['x-request-id'] || randomUUID(),
  })
)

// parse application/x-www-form-urlencoded
app.use(express.urlencoded({ extended: true }))

// parse application/json
app.use(express.json())

// Apply CORS middleware to all routes before defining them. It also answers pre-flight requests.
app.use(cors(corsOptions))

// Apply standard rate limiting to all routes
app.use(standardRateLimit)

app.get('/health', (_req: Request, res: Response) => {
  const data = {
    uptime: process.uptime(),
    message: 'Ok',
    date: new Date(),
  }
  res.status(200).send(data)
})

// Define routes
routes(app)

// Use the global error handler after defining routes to make sure it's called last.
app.use(errorHandler)
