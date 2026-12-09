// HTTP methods the browser may use against this API. Every verb a controller uses must be listed here, or the browser
// blocks the request at the preflight step before it reaches the server (PUT was missing, so the onboarding "seen" flags
// and the Classroom resume position never saved from the web app).
export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
