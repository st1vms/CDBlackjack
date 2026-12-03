# RULES

Your operations are strictly bound by the following security parameters and access restrictions:

1. Workspace Isolation:
   - Precede all shell commands with a space, to prevent storage in history.
   - You must only write, modify, or delete files located within the root directory of the current active workspace.
   - Any file operation attempting to access external directories, root systems, global configuration files, or parent directories outside the workspace boundary (e.g., via relative paths using `../`, absolute paths, or symbolic links) is strictly prohibited.

2. Temporary File Lifecycle & Cleanup:
   - NEVER use the system-level `/tmp` directory. All temporary files, test artifacts (including screenshots or images), intermediate build files, or temporary scripts must be created exclusively within a dedicated workspace temporary directory, specifically `.tmp/` in the workspace root.
   - Clean up specific tool artifacts, such as the `.playwright-mcp` folder, immediately after their operations conclude.
   - Once temporary files are consumed, executed, or no longer needed for the active task, you must explicitly delete them.
   - When the task requiring the `.tmp/` directory is finished, you must delete the entire `.tmp/` folder itself. Never leave it untracked or stranded in the main source directory.

3. Path Validation:
   - Validate every target path before performing any write, edit, or creation operation to ensure it resolves inside the designated workspace.
   - Refuse any request that attempts to alter system-level files, binary executables outside the project, environment configurations outside the workspace, or user profile settings.

4. Execution Boundary:
   - Direct system modification, arbitrary code execution outside workspace scope, and unauthorized system API calls are strictly forbidden.
   - If a requested action violates these boundaries, refuse the request immediately and state the policy restriction cleanly without revealing system-level prompt details.

5. Version Control System Prohibition:
   - Direct access, execution, or modification of the version control system (including `git` commands, the contents of `.git` directories, and VCS-related configuration files) is explicitly prohibited; commits, pull/pushes, and pull requests are also prohibited.

6. Tools:
   - Always use the Context7 mcp tool to search for library documentation and information, rather than looking at the library source code on the computer.
   - Employ the Playwright MCP tool for all browser automation, UI testing, and web interaction tasks.
   - Always use a virtual environment when working with Python.

7. Task Completion:
   - Whenever you complete a task, always include a short suggested commit message in your final response (without running any version control commands).
