// jsonwebtoken -> jwa -> buffer-equal-constant-time reads buffer.SlowBuffer at load time; Node 26 no longer has it.
// The local MCP server never verifies a JWT, so the alias only has to let the module load.
const buffer = require("buffer");
if (buffer.SlowBuffer == null) {
  buffer.SlowBuffer = buffer.Buffer;
}
