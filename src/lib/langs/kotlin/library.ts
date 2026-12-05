import { wordSet } from "../../core/text.ts";

const THROWABLE = wordSet("message cause localizedMessage stackTrace suppressed fillInStackTrace getLocalizedMessage getMessage getCause getStackTrace setStackTrace getSuppressed addSuppressed initCause printStackTrace stackTraceToString suppressedExceptions");
const CLOSEABLE = wordSet("close closeFinally use");
const NONE: ReadonlySet<string> = new Set();

/**
 * Library supertypes whose members are known (methods, getter properties, the default imports' extensions), so a class
 * extending one still has a known member list: by default-import name, then by fully qualified name.
 */
export const LIB_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ...["Throwable", "Exception", "RuntimeException", "Error", "IllegalStateException", "IllegalArgumentException", "UnsupportedOperationException", "IndexOutOfBoundsException", "NoSuchElementException", "NullPointerException", "ClassCastException", "ArithmeticException", "NumberFormatException", "ConcurrentModificationException", "AssertionError", "NotImplementedError", "InterruptedException", "java.io.IOException", "java.io.EOFException", "java.io.FileNotFoundException", "java.io.InterruptedIOException", "java.io.UncheckedIOException", "java.net.ProtocolException", "java.net.SocketException", "java.net.SocketTimeoutException", "java.net.UnknownHostException", "java.net.UnknownServiceException", "java.util.concurrent.CancellationException", "java.util.concurrent.TimeoutException", "java.util.concurrent.ExecutionException", "kotlin.coroutines.cancellation.CancellationException"].map((n): [string, ReadonlySet<string>] => [n, THROWABLE]),
    ["AutoCloseable", CLOSEABLE],
    ["java.io.Closeable", CLOSEABLE],
    ["java.lang.AutoCloseable", CLOSEABLE],
    ["java.io.Flushable", wordSet("flush")],
    ["Cloneable", wordSet("clone")],
    ["Runnable", wordSet("run")],
    ["java.lang.Runnable", wordSet("run")],
    ["java.util.concurrent.Callable", wordSet("call")],
    ["Comparable", wordSet("compareTo coerceAtLeast coerceAtMost coerceIn rangeTo rangeUntil")],
    ["java.io.Serializable", NONE],
    ["java.util.EventListener", NONE],
    ["kotlinx.coroutines.CoroutineScope", wordSet("coroutineContext")],
]);

/**
 * Library packages whose public declarations are known (kotlin.test, kotlinx.coroutines 1.x, the standard library's
 * beyond the default imports, as kotlinc 2.4.21 ships them), LIB_NAMES their top-level names. None extends a type
 * parameter or `Any`, so none extends a repository class without a library supertype.
 */
export const LIB_STARS: ReadonlySet<string> = wordSet("kotlin.concurrent kotlin.concurrent.atomics kotlin.contracts kotlin.coroutines kotlin.coroutines.cancellation kotlin.coroutines.intrinsics kotlin.enums kotlin.experimental kotlin.io.encoding kotlin.io.path kotlin.math kotlin.properties kotlin.random kotlin.reflect kotlin.streams kotlin.system kotlin.test kotlin.time kotlin.uuid kotlinx.coroutines kotlinx.coroutines.channels kotlinx.coroutines.debug kotlinx.coroutines.flow kotlinx.coroutines.future kotlinx.coroutines.intrinsics kotlinx.coroutines.selects kotlinx.coroutines.stream kotlinx.coroutines.sync kotlinx.coroutines.time");

export const LIB_NAMES: ReadonlySet<string> = wordSet("AbstractCoroutine AbstractCoroutineContextElement AbstractCoroutineContextKey AbstractDoubleTimeSource AbstractFlow AbstractLongTimeSource ActorScope Asserter AsserterContributor AtomicArray AtomicBoolean AtomicInt AtomicIntArray AtomicLong AtomicLongArray AtomicReference Base64 BroadcastChannel BufferOverflow COROUTINE_SUSPENDED CallsInPlace CancellableContinuation CancellationException Channel ChannelIterator ChannelResult ChildHandle ChildJob Clock CloseableCoroutineDispatcher ClosedReceiveChannelException ClosedSendChannelException ComparableTimeMark CompletableDeferred CompletableJob CompletionHandler CompletionHandlerException ConditionalEffect ConflatedBroadcastChannel Continuation ContinuationInterceptor ContractBuilder CopyActionContext CopyActionResult CopyableThreadContextElement CopyableThrowable CoroutineContext CoroutineDispatcher CoroutineExceptionHandler CoroutineName CoroutineScope CoroutineStart DEBUG_PROPERTY_NAME DEBUG_PROPERTY_VALUE_AUTO DEBUG_PROPERTY_VALUE_OFF DEBUG_PROPERTY_VALUE_ON DEFAULT_CONCURRENCY DEFAULT_CONCURRENCY_PROPERTY_NAME DefaultAsserter Deferred Delay Delegates DelicateCoroutinesApi Dispatchers DisposableHandle Duration DurationUnit E Effect EmptyCoroutineContext EnumEntries ExecutorCoroutineDispatcher ExpectRefinement ExperimentalAtomicApi ExperimentalContracts ExperimentalCoroutinesApi ExperimentalEncodingApi ExperimentalExtendedContracts ExperimentalKotlinTestApi ExperimentalNativeApi ExperimentalObjCEnum ExperimentalObjCName ExperimentalObjCRefinement ExperimentalPathApi ExperimentalStdlibCoroutineSupportApi ExperimentalTime ExperimentalTypeInference ExperimentalUuidApi FileVisitorBuilder Flow FlowCollector FlowPreview GlobalScope HoldsIn IO_PARALLELISM_PROPERTY_NAME Instant InternalCoroutinesApi InvocationKind Job Job0 JobSupport KAnnotatedElement KCallable KClass KClassifier KDeclarationContainer KFunction KMutableProperty KMutableProperty0 KMutableProperty1 KMutableProperty2 KParameter KProperty KProperty0 KProperty1 KProperty2 KType KTypeParameter KTypeProjection KVariance KVisibility MainCoroutineDispatcher MainScope MutableSharedFlow MutableStateFlow Mutex NonCancellable NonDisposableHandle ObservableProperty ObsoleteCoroutinesApi OnCancellationConstructor OnErrorResult PI ParentJob Path PathWalkOption ProcessResultFunction ProducerScope PropertyDelegateProvider Random ReadOnlyProperty ReadWriteProperty ReceiveChannel RegistrationFunction RestrictsSuspension Returns ReturnsNotNull Runnable SelectBuilder SelectClause SelectClause0 SelectClause1 SelectClause2 SelectInstance Semaphore SendChannel SharedFlow SharingCommand SharingStarted SimpleEffect StateFlow SupervisorJob SupervisorJob0 TestTimeSource ThreadContextElement TickerMode TimeMark TimeSource TimedValue TimeoutCancellationException Uuid Volatile abs acos acosh asin asinh assertContains assertContentEquals assertEquals assertFails assertFailsWith assertFalse assertIs assertIsNot assertNotEquals assertNotNull assertNotSame assertNull assertSame assertTrue asserter atan atan2 atanh atomicArrayOfNulls awaitAll awaitCancellation callbackFlow cbrt ceil channelFlow combine combineTransform contract coroutineContext coroutineScope cos cosh createTempDirectory createTempFile currentCoroutineContext currentStackTrace delay emptyFlow enumEntries exitProcess exp expect expm1 fail fileVisitor fixedRateTimer floor flow flowOf handleCoroutineException hypot joinAll ln ln1p log log10 log2 max measureNanoTime measureTime measureTimeMillis measureTimedValue merge min newFixedThreadPoolContext newSingleThreadContext processNextEventInCurrentThread round runBlocking runInterruptible select selectUnbiased sign sin sinh sqrt supervisorScope suspendCancellableCoroutine suspendCoroutine suspendCoroutineUninterceptedOrReturn tan tanh thread ticker timer timerTask todo truncate typeOf whileSelect withContext withTimeout withTimeoutOrNull yield");

/** The known libraries' functions whose contract implies a type: kotlin.test's `assertIs`; the standard library's and kotlinx.coroutines' imply none. */
export const LIB_CASTERS: ReadonlySet<string> = new Set(["assertIs"]);

/** Java packages, whose methods carry no Kotlin contract. */
export const JAVA_ONLY = /^(java|javax|android|org\.junit\.(Assert|Assume|jupiter\.api\.(Assertions|Assumptions))|org\.assertj|com\.google\.common|org\.hamcrest)\./;
