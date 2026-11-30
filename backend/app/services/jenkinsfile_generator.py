import json
import re
from pathlib import Path
from typing import Any, Dict, List

_DANGEROUS_PATTERNS = [
    re.compile(r"rm\s+-rf\s+/(\s|$)"),
    re.compile(r"(ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})"),
    re.compile(r"-----BEGIN [A-Z ]+ PRIVATE KEY-----"),
    re.compile(r"\bcurl\b[^|\n]*\|\s*(?:ba)?sh\b"),
]


def load_inline_commands() -> Dict[str, str]:
    candidates = [
        Path("/app/applet/inline-commands.json"),
        Path("inline-commands.json"),
        Path("../inline-commands.json"),
        Path(__file__).resolve().parents[3] / "inline-commands.json",
    ]
    for path in candidates:
        if path.exists():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                return {}
    return {}


def _escape_single(val: str) -> str:
    return (val or "").replace("\\", "\\\\").replace("'", "\\'")


def _escape_double(val: str) -> str:
    return (val or "").replace("\\", "\\\\").replace('"', '\\"')


def _render_template(template: str, vars_map: Dict[str, str]) -> str:
    if not template:
        return ""
    rendered = re.sub(
        r"\$\{([A-Za-z0-9_]+)\}",
        lambda m: vars_map.get(m.group(1), m.group(0)),
        template,
    )
    return re.sub(r"[ \t]{2,}", " ", rendered).strip()


def validate_jenkinsfile_safety(jenkinsfile_text: str) -> None:
    if not jenkinsfile_text or "pipeline {" not in jenkinsfile_text:
        raise ValueError("Generated Jenkinsfile does not contain a valid Declarative pipeline block.")
    for pat in _DANGEROUS_PATTERNS:
        if pat.search(jenkinsfile_text):
            raise ValueError("Generated Jenkinsfile contains unsafe shell commands or embedded secret material.")


def _resolve_inline_command(
    step: Dict[str, Any],
    branch_cfg: Dict[str, Any],
    pipeline_cfg: Dict[str, Any],
    inline_cmds: Dict[str, str],
) -> str:
    stype = step.get("type", "")
    c = step.get("config") or {}
    tmpl = inline_cmds.get(stype, "")

    if stype in ("ShellScript", "CustomBuildScript", "CustomSecurityScript", "CustomScript"):
        script = (c.get("script") or "").strip()
        if script:
            return script

    if stype == "GitCheckout":
        branch = c.get("branch") or branch_cfg.get("branch") or pipeline_cfg.get("singleBranch") or "main"
        repo_url = (
            c.get("repoUrl")
            or (pipeline_cfg.get("multibranchConfig") or {}).get("repoUrl")
            or (pipeline_cfg.get("singleBranchRepo") or {}).get("repoUrl")
            or ""
        )
        return _render_template(tmpl, {"BRANCH": branch, "REPO_URL": repo_url})

    if stype == "MavenBuild":
        goals = c.get("mavenGoals") or ["clean", "test", "package"]
        pom = (c.get("pomPath") or "").strip()
        settings_xml = (c.get("mavenSettingsXml") or "").strip()
        profiles = (c.get("mavenProfiles") or "").strip()
        test_flag = "-DskipTests" if c.get("skipTests") else ""
        return _render_template(
            tmpl,
            {
                "POM_FLAG": f"-f {pom}" if pom and pom != "pom.xml" else "",
                "SETTINGS_FLAG": f"-s {settings_xml}" if settings_xml else "",
                "PROFILES_FLAG": f"-P{profiles}" if profiles else "",
                "TEST_FLAG": test_flag,
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
                "MAVEN_GOALS": " ".join(goals),
            },
        )

    if stype == "SonarQubeScan":
        project_key = c.get("projectKey") or pipeline_cfg.get("identifier") or "service-key"
        project_name = c.get("projectName") or pipeline_cfg.get("name") or project_key
        sources = c.get("sourceDirectory") or "src/"
        runner = c.get("scannerConfig") or "sonar-scanner"
        scanner_bin = "mvn sonar:sonar" if runner == "maven" else ("./gradlew sonar" if runner == "gradle" else "sonar-scanner")
        tmpl = inline_cmds.get("SonarQubeScan") or "${SCANNER_BIN} ${PROJECT_KEY_FLAG} ${PROJECT_NAME_FLAG} ${SOURCES_FLAG} ${SERVER_URL_FLAG} ${ADDITIONAL_ARGS}"
        cmd = tmpl.replace("${SCANNER_BIN}", scanner_bin)
        cmd = cmd.replace("${PROJECT_KEY_FLAG}", f"-Dsonar.projectKey={project_key}" if project_key else "")
        cmd = cmd.replace("${PROJECT_NAME_FLAG}", f'-Dsonar.projectName="{project_name}"' if project_name else "")
        cmd = cmd.replace("${SOURCES_FLAG}", f"-Dsonar.sources={sources}" if sources else "")
        cmd = cmd.replace("${SERVER_URL_FLAG}", "")
        cmd = cmd.replace("${ADDITIONAL_ARGS}", (c.get("additionalArgs") or "").strip())
        cmd = " ".join(cmd.split())
        sh_line = f"sh '{_escape_single(cmd)}'"
        if runner == "sonar-scanner":
            return [
                "withSonarQubeEnv('sonar-server') {",
                '  withEnv(["PATH+SONAR=${tool \'SonarScanner\'}/bin"]) {',
                f"    {sh_line}",
                "  }",
                "}",
            ]
        return [
            "withSonarQubeEnv('sonar-server') {",
            f"  {sh_line}",
            "}",
        ]
    if stype in ("TrivyFSScan", "TrivyImageScan"):
        scan_type = c.get("scanType") or ("image" if stype == "TrivyImageScan" else "fs")
        target = c.get("target") or "."
        report = c.get("reportName") or ("trivy-image-report.html" if scan_type == "image" else "trivy-fs-report.html")
        return _render_template(tmpl, {"SCAN_TYPE": scan_type, "REPORT_NAME": report, "TARGET": target})

    if stype in ("DockerBuildAndTag", "ContainerImageBuild"):
        img_name = c.get("imageName") or pipeline_cfg.get("identifier") or "app-image"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "1.0"
        return _render_template(
            inline_cmds.get("DockerBuildAndTag", tmpl),
            {
                "DOCKER_CMD": "docker buildx build" if c.get("dockerEngineConfig") == "DockerBuildx" else "docker build",
                "DOCKERFILE_FLAG": "",
                "TARGET_STAGE_FLAG": "",
                "CACHE_FLAG": "",
                "BUILD_ARGS_FLAGS": "",
                "IMAGE_REF": f"{img_name}:{img_tag}",
                "BUILD_CONTEXT": c.get("buildContext") or ".",
            },
        )

    if stype == "DockerPush":
        reg_url = (c.get("registryUrl") or "docker.io").replace("https://", "").replace("http://", "").rstrip("/")
        repo = c.get("repository") or c.get("imageName") or pipeline_cfg.get("identifier") or "platform/app"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "1.0"
        return _render_template(tmpl, {"FULL_IMAGE_REF": f"{reg_url}/{repo}:{img_tag}"})

    if tmpl:
        return tmpl

    return (c.get("script") or f"echo 'Running {step.get('name', stype)}'").strip()


def _render_step_lines(step: Dict[str, Any], branch_cfg: Dict[str, Any], pipeline_cfg: Dict[str, Any]) -> List[str]:
    if step.get("enabled") is False:
        return [f"// Step \"{step.get('name', 'unnamed')}\" is disabled"]

    stype = step.get("type", "")
    c = step.get("config") or {}
    inline_cmds = load_inline_commands()

    if stype in ("ManualApproval", "EnvironmentApproval", "DeploymentApproval"):
        msg = c.get("approvalMessage") or f"Approve {step.get('name', 'deployment')}?"
        approvers = ",".join(c.get("approvers") or ["sre-lead"])
        return [f"input message: '{_escape_single(msg)}', submitter: '{_escape_single(approvers)}'"]

    raw_cmd = _resolve_inline_command(step, branch_cfg, pipeline_cfg, inline_cmds)
    if "\n" in raw_cmd:
        return [f"sh '''\n{raw_cmd}\n'''"]
    return [f"sh '{_escape_single(raw_cmd)}'"]


def generate_jenkinsfile_for_branch(
    pipeline_cfg: Dict[str, Any],
    branch: str,
    version: int = 1,
) -> str:
    generated_map = pipeline_cfg.get("generatedJenkinsfiles") or {}
    if isinstance(generated_map, dict) and branch in generated_map:
        pre_rendered = (generated_map[branch] or {}).get("content")
        if isinstance(pre_rendered, str) and "pipeline {" in pre_rendered:
            validate_jenkinsfile_safety(pre_rendered)
            return pre_rendered

    mb = pipeline_cfg.get("multibranchConfig") or {}
    branch_cfg = (mb.get("branchConfigs") or {}).get(branch) or {}
    stages = branch_cfg.get("stages") or pipeline_cfg.get("stages") or []

    active_steps = [
        st_step
        for st in stages
        for st_step in (st.get("steps") or [])
        if st_step.get("enabled") is not False
    ]
    uses_maven = any(
        s.get("type") in ("MavenBuild", "MavenDeployNexus")
        or (s.get("type") == "SonarQubeScan" and (s.get("config") or {}).get("scannerConfig") == "maven")
        for s in active_steps
    )
    sonar_step = next(
        (s for s in active_steps if s.get("type") in ("SonarQubeScan", "QualityGate")),
        None,
    )
    uses_sonar = sonar_step is not None
    tools_block = [
        "",
        "  tools {",
        "    maven 'maven3'",
        "  }",
    ] if uses_maven else []
    sonar_env_lines: List[str] = []
    if uses_sonar:
        sonar_cred = ((sonar_step.get("config") or {}).get("credentialsRef") or "sonarqube-token")
        sonar_cred = sonar_cred.replace('<+secrets.getValue("', "").replace('")>', "")
        sonar_env_lines = [
            '    SONARQUBE_SERVER = "sonar-server"',
            f"    SONAR_TOKEN = credentials('{_escape_single(sonar_cred)}')",
        ]

    lines: List[str] = [
        "// ============================================================================",
        f"// Auto-Generated Jenkinsfile by DevForge CI/CD SaaS (Config v{version})",
        "// Command Templates: inline-commands.json (Direct Inline CLI Execution)",
        f"// Pipeline: {pipeline_cfg.get('name', 'pipeline')} | Branch: {branch}",
        "// ============================================================================",
        "",
        "pipeline {",
        "  agent any",
        *tools_block,
        "",
        "  options {",
        "    timestamps()",
        "    disableConcurrentBuilds()",
        "    timeout(time: 60, unit: 'MINUTES')",
        "  }",
        "",
        "  environment {",
        f'    PIPELINE_NAME = "{_escape_double(pipeline_cfg.get("name", "pipeline"))}"',
        f'    TARGET_BRANCH = "{_escape_double(branch)}"',
        *sonar_env_lines,
        "  }",
        "",
        "  stages {",
    ]

    if not stages:
        lines.extend(
            [
                f"    stage('Build { _escape_single(branch) }') {{",
                "      steps {",
                f"        echo 'Executing pipeline on branch {_escape_single(branch)}'",
                "      }",
                "    }",
            ]
        )
    else:
        for st in stages:
            st_name = _escape_single(st.get("name", "Stage"))
            lines.append(f"    stage('{st_name}') {{")
            lines.append("      steps {")
            steps = st.get("steps") or []
            if not steps:
                lines.append(f"        echo 'Stage {st_name} has no configured steps'")
            else:
                for step in steps:
                    for sl in _render_step_lines(step, branch_cfg, pipeline_cfg):
                        lines.append(f"        {sl}")
            lines.append("      }")
            lines.append("    }")

    lines.extend(
        [
            "  }",
            "",
            "  post {",
            "    always {",
            f'      echo "Completed {_escape_double(pipeline_cfg.get("name", "pipeline"))} on {_escape_double(branch)}"',
            "    }",
            "  }",
            "}",
        ]
    )

    rendered = "\n".join(lines)
    validate_jenkinsfile_safety(rendered)
    return rendered
