import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@apollo/server/express4';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { typeDefs } from './graphql/typeDefs';
import { resolvers } from './graphql/resolvers';
import { errorHandler } from './middleware/errorHandler';
import { restRoutes } from './routes';
import { logger } from './utils/logger';
import { connectDatabase } from './database';
import { connectRedis, disconnectRedis, getRedis } from './utils/redis';
import { disconnectDatabase } from './database';
import {
  apiRateLimit,
  corsOrigin,
  parseOrigins,
  requestContext,
  securityHeaders,
} from './middleware/http';


const PORT = process.env.PORT || 4000;

async function startServer() {
  try {
    await connectDatabase();
    logger.info('Database connected');

    await connectRedis(); // optional cache; logs its own status

    const app = express();
    const httpServer = createServer(app);

    // Behind Render/a load balancer, req.ip must come from X-Forwarded-For
    // for rate limiting to see real clients. Opt-in via TRUST_PROXY=1.
    if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
    app.disable('x-powered-by');
    app.use(securityHeaders);
    app.use(requestContext);
    app.use(cors({
      // FRONTEND_URL may be a comma-separated allow-list; CORS_ORIGINS adds
      // extra origins such as the GitHub Pages live demo.
      origin: corsOrigin(parseOrigins(process.env.FRONTEND_URL, process.env.CORS_ORIGINS)),
      credentials: true,
    }));
    app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '256kb' }));
    app.use(express.urlencoded({ extended: true, limit: '256kb' }));

    app.get('/health', (_req, res) => {
      res.json({
        status: 'ok',
        service: 'meetsync-backend',
        uptimeSeconds: Math.round(process.uptime()),
        redis: getRedis() ? 'connected' : 'unavailable (cache optional)',
        timestamp: new Date().toISOString(),
      });
    });

    app.use('/api', apiRateLimit(), restRoutes);

    const schema = makeExecutableSchema({
      typeDefs,
      resolvers,
    });

    const server = new ApolloServer({
      schema,
      plugins: [ApolloServerPluginDrainHttpServer({ httpServer })],
      introspection: process.env.NODE_ENV !== 'production',
    });

    await server.start();

    app.use(
      '/graphql',
      expressMiddleware(server, {
        context: async ({ req }) => {
          const token = req.headers.authorization?.replace('Bearer ', '');
          return { token, req };
        },
      })
    );

    app.use(errorHandler);

    httpServer.listen(PORT, () => {
      logger.info(`🚀 Server ready at http://localhost:${PORT}`);
      logger.info(`📊 GraphQL endpoint: http://localhost:${PORT}/graphql`);
    });

    // Graceful shutdown: stop accepting work, drain HTTP, then close
    // Redis/DB so deploys and scale-in events don't drop requests.
    let shuttingDown = false;
    const shutdown = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${signal} received, shutting down gracefully`);
      httpServer.close(async () => {
        await disconnectRedis().catch(() => undefined);
        await disconnectDatabase().catch(() => undefined);
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 15_000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();

