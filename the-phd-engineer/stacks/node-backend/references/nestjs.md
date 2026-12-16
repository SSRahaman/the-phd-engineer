# NestJS 12 — the request lifecycle, guards, pipes, filters and what version 12 changed

This page covers NestJS 12: the order a request passes through middleware, guards, interceptors, pipes and filters, how each is bound, validation with classes or with Standard Schema, the lifecycle hooks, and the changes from version 11.

## Which NestJS is this project on

Read `package.json` for `@nestjs/core`. Version 12 runs on Node 20.19 or newer, or 22.12 or
newer. Its command-line tool (`nest new`, `nest build`, `nest upgrade`) needs Node 22.22.3,
24.15, or 26 and newer. A project on 11 is moved with:

```sh
nest upgrade --dry-run    # shows what would change
nest upgrade              # moves @nestjs/* to 12, TypeScript to 6, applies mechanical edits
```

## The order of a request

NestJS runs these in a fixed order. Knowing it tells you where a check belongs.

1. **Middleware.** Global first, then module middleware.
2. **Guards.** Global, then controller, then route.
3. **Interceptors, before the handler.** Global, controller, route.
4. **Pipes.** Global, controller, route, then each route parameter. With several
   parameters, the last parameter's pipes run first.
5. **The controller method,** which calls the service.
6. **Interceptors, after the handler,** in the reverse order: route, controller, global.
7. **Exception filters,** only when something threw and nothing caught it: route, then
   controller, then global. The lowest level that matches handles the exception, and an
   exception does not pass from one filter to the next.

Two consequences that surprise people:

- **A guard runs before any pipe.** Inside a guard the body is parsed but not validated or
  transformed. A guard that reads `request.body.ownerId` is reading unchecked input.
- **An exception thrown in middleware reaches only global filters.** A filter bound to a
  controller or a method never sees it.

## Guards: authentication and authorisation

A guard is a class with `canActivate(context)` that returns a boolean, a promise or an
observable. Returning `false` makes Nest answer 403 "Forbidden resource". Throw
`UnauthorizedException` yourself when the caller is not signed in at all, so the status is
401.

```ts
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.get(Roles, context.getHandler());
    if (!roles) return true;
    const { user } = context.switchToHttp().getRequest();
    if (!user) throw new UnauthorizedException();
    return roles.some((role) => user.roles?.includes(role));
  }
}

export const Roles = Reflector.createDecorator<string[]>();
```

Three ways to bind a guard, and the difference matters:

| How | Scope | Can inject dependencies |
|---|---|---|
| `@UseGuards(RolesGuard)` on a method or controller | that method or controller | yes |
| `app.useGlobalGuards(new RolesGuard())` | every route | **no**, it is created outside the modules |
| `{ provide: APP_GUARD, useClass: RolesGuard }` in a module's providers | every route | yes |

Prefer the `APP_GUARD` provider for a guard that should cover everything: a new controller is
protected by default, and a route that must be public is marked with a decorator the guard
reads. `useGlobalGuards` also does not cover the microservice side of a hybrid app.

Role and permission checks answer "may this kind of user call this route". Whether this user
may touch **this record** is checked in the service, with the record in hand.

## Pipes: validation and transformation

A pipe runs on a handler argument just before the method. If it throws, the method does not
run. The built-in pipes are `ValidationPipe`, `StandardSchemaValidationPipe`, `ParseIntPipe`,
`ParseFloatPipe`, `ParseBoolPipe`, `ParseArrayPipe`, `ParseUUIDPipe`, `ParseEnumPipe`,
`DefaultValuePipe`, `ParseFilePipe` and `ParseDatePipe`.

```ts
@Get(':id')
findOne(@Param('id', ParseUUIDPipe) id: string) { /* id is a UUID or the caller got a 400 */ }

@Get()
list(@Query('active', new DefaultValuePipe(false), ParseBoolPipe) active: boolean) {}
```

A `Parse*` pipe answers 400 when the value does not parse, and throws on a missing value
unless it is created with `optional: true` or a `DefaultValuePipe` runs first.

### Validation with classes

`ValidationPipe` uses the `class-validator` and `class-transformer` packages.

```ts
// main.ts
app.useGlobalPipes(new ValidationPipe({
  whitelist: true,              // strip properties that have no validation decorator
  forbidNonWhitelisted: true,   // or refuse the request instead of stripping
  transform: true,              // make DTO instances and convert primitive params
}));
```

- **The DTO must be a class.** TypeScript erases interfaces and type-only imports, so the
  pipe has nothing to read from them and validates nothing.
- **Without `whitelist`, extra properties pass through** to your service and from there, if
  you spread the object, to your database.
- **Arrays are not validated element by element** by `ValidationPipe`, because the generic
  type is erased. Use `ParseArrayPipe` with `items`.
- **`@IsOptional()` also accepts `null`.** For "may be left out, must not be null" the Nest
  page suggests `@ValidateIf((_, value) => value !== undefined)`.
- `disableErrorMessages: true` keeps the validation details out of the response.
- Derived DTOs come from `@nestjs/mapped-types`: `PartialType`, `PickType`, `OmitType`,
  `IntersectionType`. `@nestjs/swagger` and `@nestjs/graphql` export their own versions; in
  a project that uses one of those, import from it.
- Registered with `useGlobalPipes`, the pipe cannot inject dependencies. Use an `APP_PIPE`
  provider when it needs them.

### Validation with Standard Schema (new in 12)

`StandardSchemaValidationPipe` validates with any library that implements Standard Schema,
such as Zod, Valibot or ArkType. The schema is attached on the parameter decorator.

```ts
// main.ts
app.useGlobalPipes(new StandardSchemaValidationPipe());

// controller
const CreateUser = z.object({ email: z.string().max(254), name: z.string().min(1).max(100) });

@Post()
create(@Body({ schema: CreateUser }) body: z.infer<typeof CreateUser>) {}
```

The same `schema` option exists on `@Query()` and `@Param()`. The two validation pipes can
both be registered; each handles only the parameters it applies to. The Nest pipes page
recommends the built-in pipe over a hand-written Zod pipe for production. On the way out,
`StandardSchemaSerializerInterceptor` with `@SerializeOptions({ schema })` shapes the
response with a schema.

Follow what the project already does. Do not introduce a second validation style into a
codebase that has one.

## Exception filters: the error response

The built-in global filter handles `HttpException` and its subclasses, and answers anything
else with status 500 and the message "Internal server error". That default is safe. What it
does not do is log: built-in filters never log an `HttpException`.

```ts
throw new NotFoundException('No such user');
throw new ConflictException('That email is taken', { cause: err });   // cause is for logs only
```

- `HttpException(response, status, options)`: a string `response` sets the message; an
  object replaces the whole body. `options.cause` is never serialised. `options.errorCode`
  **is** serialised into the body.
- Do not pass an `Error` as the `response`; pass it as `cause`.
- The built-in exceptions cover the common statuses: `BadRequestException`,
  `UnauthorizedException`, `ForbiddenException`, `NotFoundException`, `ConflictException`,
  `PayloadTooLargeException`, `UnsupportedMediaTypeException`,
  `UnprocessableEntityException`, `ServiceUnavailableException` and more.

A catch-all filter gives one place to log and to shape every error. Written with
`HttpAdapterHost` it works on both the Express and the Fastify adapter.

```ts
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    const known = exception instanceof HttpException;
    const status = known ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    if (!known) logger.error(exception);            // the project's own logger
    const body = known ? exception.getResponse() : { statusCode: status, message: 'Internal server error' };
    httpAdapter.reply(ctx.getResponse(), body, status);
  }
}
```

Register it with `{ provide: APP_FILTER, useClass: AllExceptionsFilter }` so it can inject.
`app.useGlobalFilters()` cannot inject and does not apply to gateways or hybrid apps. When a
catch-all and a type-specific filter are both bound, declare the catch-all first so the
specific one still gets its type. A filter does not replace the process-level handlers:
errors from a timer or an unawaited promise never reach it.

## Lifecycle hooks and shutdown

| Hook | When |
|---|---|
| `onModuleInit()` | the module's dependencies are resolved |
| `onApplicationBootstrap()` | all modules are initialised, before listening |
| `onModuleDestroy()` | a termination signal arrived, or `app.close()` was called |
| `beforeApplicationShutdown(signal)` | after every `onModuleDestroy`, before connections close |
| `onApplicationShutdown(signal)` | after connections close |

- **The shutdown hooks run on a signal only if you call `app.enableShutdownHooks()`** at
  bootstrap. It is off by default. Without it, `SIGTERM` ends the process with no clean-up.
- Nest waits for a hook that returns a promise.
- `app.close()` does not end the process; a timer or an open handle keeps it alive.
- On the Express adapter, version 12 drains requests in flight during shutdown.
- `SIGTERM` cannot be intercepted on Windows.
- Hooks are not called on request-scoped classes.
- In version 12 hooks run by module level (deeply imported and global modules first on the
  way up, the reverse on the way down). An app that relied on the old order should be checked.

For health checks the Terminus package is the Nest answer. In version 12 a custom indicator
uses `HealthIndicatorService` (`check(key)`, then `.up()` or `.down()`); the older
`HealthIndicator` class and `HealthCheckError` are removed.

## Other version 12 changes worth knowing

- **Packaging.** All core packages are ES modules. A CommonJS app keeps working because Node
  can `require` an ES module. On AWS Lambda that ability is off by default; a CommonJS app
  there sets `NODE_OPTIONS=--experimental-require-module`.
- **Test runner.** `nest new` offers Vitest for an ES-module project and Jest for a CommonJS
  one. Jest can load the ES-module-only packages only on Node 24.9 or newer.
- **`@Optional()` is not inherited** by a subclass that declares its own constructor.
- **Configuration.** `@nestjs/config` accepts any Standard Schema as `validationSchema`.
- **Logging.** `ConsoleLogger` writes structured parameters by default; `structuredParams:
  false` turns that off.
- **CSRF.** The Nest page names `csrf-csrf` for the Express adapter (it needs session
  middleware or `cookie-parser` first) and `@fastify/csrf-protection` for the Fastify adapter
  (it needs a storage plugin such as `@fastify/cookie` first).

## Not read for this skill

The interceptors, middleware, authentication, rate-limiting (only a version 11 page turned up
in search) and Terminus pages; the microservices and GraphQL sections. Read the current page
before using an API from one of them.

## Sources

- https://docs.nestjs.com/migration-guide
- https://docs.nestjs.com/faq/request-lifecycle
- https://docs.nestjs.com/guards
- https://docs.nestjs.com/pipes
- https://docs.nestjs.com/techniques/validation
- https://docs.nestjs.com/exception-filters
- https://docs.nestjs.com/fundamentals/lifecycle-events
- https://docs.nestjs.com/security/csrf
