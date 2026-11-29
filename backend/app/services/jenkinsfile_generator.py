import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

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


def validate_jenkinsfile_safety(jenkinsfile_text: str) -> None:
    if not jenkinsfile_text or "pipeline {" not in jenkinsfile_text:
        raise ValueError("Generated Jenkinsfile does not contain a valid Declarative pipeline block.")
    for pat in _DANGEROUS_PATTERNS:
        if pat.search(jenkinsfile_text):
            raise ValueError("Generated Jenkinsfile contains unsafe shell commands or embedded secret material.")


def _render_step_lines(step: Dict[str, Any], branch_cfg: Dict[str, Any], pipeline_cfg: Dict[str, Any]) -> List[str]:
    if step.get("enabled") is False:
        return [f"// Step \"{step.get('name', 'unnamed')}\" is disabled"]

    stype = step.get("type", "")
    c = step.get("config") or {}
    inline_cmds = load_inline_commands()

    if stype == "GitCheckout":
        branch = c.get("branch") or branch_cfg.get("branch") or pipeline_cfg.get("singleBranch") or "main"
        repo_url = (
            c.get("repoUrl")
            or (pipeline_cfg.get("multibranchConfig") or {}).get("repoUrl")
            or (pipeline_cfg.get("singleBranchRepo") or {}).get("repoUrl")
            or ""
        )
        cred_id = (c.get("credentialsRef") or "github-creds").replace('<+secrets.getValue("', "").replace('")>', "")
        return [f"gitCheckout('{_escape_single(branch)}', '{_escape_single(repo_url)}', '{_escape_single(cred_id)}')"]

    if stype == "MavenBuild":
        goals = c.get("mavenGoals") or ["clean", "package"]
        if all(g == "test" for g in goals):
            return ["setupTool('maven')", "testApp('maven')"]
        if "compile" in goals and all(g in ("clean", "validate", "compile") for g in goals):
            return ["setupTool('maven')", "compileApp('maven')"]
        return ["setupTool('maven')", "buildApp('maven')"]

    if stype in ("PythonDependencyInstall", "PythonBuild", "PythonUnitTests", "PythonPackageCreation"):
        if stype == "PythonDependencyInstall":
            return ["setupTool('python')", "compileApp('python')"]
        if stype == "PythonUnitTests":
            return ["setupTool('python')", "testApp('python')"]
        return ["setupTool('python')", "buildApp('python')"]

    if stype in ("NpmInstall", "NodeBuild", "NodeUnitTests", "NodePackageCreation"):
        if stype == "NpmInstall":
            return ["setupTool('nodejs')", "compileApp('nodejs')"]
        if stype == "NodeUnitTests":
            return ["setupTool('nodejs')", "testApp('nodejs')"]
        return ["setupTool('nodejs')", "buildApp('nodejs')"]

    if stype in ("TrivyFSScan", "TrivyImageScan"):
        scan_type = c.get("scanType") or ("image" if stype == "TrivyImageScan" else "fs")
        target = c.get("target") or "."
        report = c.get("reportName") or ("trivy-image-report.html" if scan_type == "image" else "trivy-fs-report.html")
        return [f"trivyScan(scanType: '{_escape_single(scan_type)}', target: '{_escape_single(target)}', reportName: '{_escape_single(report)}')"]

    if stype == "SonarQubeScan":
        project_key = c.get("projectKey") or pipeline_cfg.get("identifier") or "service-key"
        project_name = c.get("projectName") or pipeline_cfg.get("name") or project_key
        return [f"SonarAnalysis(projectName: '{_escape_single(project_name)}', projectKey: '{_escape_single(project_key)}')"]

    if stype == "QualityGate":
        cred_id = (c.get("credentialsRef") or c.get("connectorRef") or "sonar-creds").replace('<+secrets.getValue("', "").replace('")>', "")
        abort_flag = "true" if c.get("failOnQualityGateError", True) else "false"
        return [f"QualityGate(abortPipeline: {abort_flag}, credentialsId: '{_escape_single(cred_id)}')"]

    if stype == "MavenDeployNexus":
        settings_cfg = c.get("mavenSettingsXml") or "nexus-config"
        return [f"PublishToNexus(mavenSettingsConfig: '{_escape_single(settings_cfg)}', maven: 'maven3')"]

    if stype in ("DockerBuildAndTag", "ContainerImageBuild"):
        img_name = c.get("imageName") or pipeline_cfg.get("identifier") or "app-image"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "${BUILD_NUMBER}"
        return [f"dockerBuild('{_escape_single(img_name)}', '{_escape_single(img_tag)}')"]

    if stype == "DockerPush":
        reg_url = (c.get("registryUrl") or "docker.io").replace("https://", "").replace("http://", "").rstrip("/")
        repo = c.get("repository") or c.get("imageName") or pipeline_cfg.get("identifier") or "platform/app"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "${BUILD_NUMBER}"
        cred_id = (c.get("credentialsRef") or "dockerhub-credentials").replace('<+secrets.getValue("', "").replace('")>', "")
        return [f"pushImage('{_escape_single(repo)}', '{_escape_single(img_tag)}', '{_escape_single(reg_url)}', '{_escape_single(cred_id)}')"]

    if stype in ("ManualApproval", "EnvironmentApproval", "DeploymentApproval"):
        msg = c.get("approvalMessage") or f"Approve {step.get('name', 'deployment')}?"
        approvers = ",".join(c.get("approvers") or ["sre-lead"])
        return [f"input message: '{_escape_single(msg)}', submitter: '{_escape_single(approvers)}'"]

    # ShellScript or inline-commands fallback
    raw_cmd = (c.get("script") or inline_cmds.get(stype) or f"echo 'Running {step.get('name', stype)}'").strip()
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

    lines: List[str] = [
        "// ============================================================================",
        f"// Auto-Generated Jenkinsfile by DevForge CI/CD SaaS (Config v{version})",
        "// Shared Library: Jenkins-shared-Library",
        f"// Pipeline: {pipeline_cfg.get('name', 'pipeline')} | Branch: {branch}",
        "// ============================================================================",
        "@Library('Jenkins-shared-Library') _",
        "",
        "pipeline {",
        "  agent any",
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
