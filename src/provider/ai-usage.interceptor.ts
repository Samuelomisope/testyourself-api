import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { aiUsageContext, featureFromPath } from './ai-usage-context';

/** Remembers which student and which part of the app a request belongs to, so any AI call it makes can be costed. */
@Injectable()
export class AiUsageInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const store = { userId: typeof req?.user?.sub === 'string' ? req.user.sub : undefined, feature: featureFromPath(req?.originalUrl ?? req?.url) };
    return new Observable((subscriber) => aiUsageContext.run(store, () => next.handle().subscribe(subscriber)));
  }
}
