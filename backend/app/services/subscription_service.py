import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.gitops import AuditLog
from app.models.subscription import ProvisioningTask, Subscription, ToolInstance
from app.models.user import User
from app.schemas.subscription import (
    ProvisioningStepView,
    ProvisioningTaskResponse,
    SubscribeRequest,
    SubscribeResponse,
    SubscriptionStatusResponse,
    ToolAvailabilityResponse,
)
from app.services.ansible_service import build_initial_steps

settings = get_settings()


def _enqueue_provisioning_task(task_id: str) -> Optional[str]:
    from app.workers.provisioning_worker import run_subscription_provisioning

    async_res = run_subscription_provisioning.apply_async(args=[task_id], queue="provisioning")
    return async_res.id


def create_subscription_and_enqueue(
    db: Session,
    user: User,
    req: SubscribeRequest,
) -> SubscribeResponse:
    if req.idempotency_key:
        existing_idem = (
            db.query(Subscription)
            .filter(
                Subscription.user_id == user.id,
                Subscription.idempotency_key == req.idempotency_key,
            )
            .first()
        )
        if existing_idem:
            task = (
                db.query(ProvisioningTask)
                .filter(ProvisioningTask.subscription_id == existing_idem.id)
                .order_by(ProvisioningTask.created_at.desc())
                .first()
            )
            return SubscribeResponse(
                subscription_id=existing_idem.id,
                provisioning_task_id=task.id if task else "",
                status=existing_idem.status,
                namespace=existing_idem.namespace,
            )

    existing = (
        db.query(Subscription)
        .filter(
            Subscription.user_id == user.id,
            Subscription.status.in_(["PENDING", "PROVISIONING", "ACTIVE"]),
        )
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Customer already has a {existing.status} subscription ({existing.id}).",
        )

    sub_id = f"sub-{uuid.uuid4().hex[:10]}"
    namespace = f"tenant-{sub_id}"
    infra_id = f"{settings.PROVIDER_CLUSTER_ID}"

    sub = Subscription(
        id=sub_id,
        user_id=user.id,
        plan=req.plan,
        status="PROVISIONING",
        namespace=namespace,
        infrastructure_id=infra_id,
        idempotency_key=req.idempotency_key,
    )
    task = ProvisioningTask(
        subscription_id=sub.id,
        status="PENDING",
        current_step="infrastructure_validation",
        steps_json=build_initial_steps(),
        sanitized_logs=f"[{datetime.now(timezone.utc).isoformat()}] Subscription {sub.id} created. Queued Ansible provisioning task.\n",
    )
    db.add(sub)
    db.add(task)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Subscription",
            action="Initiated CI/CD SaaS subscription provisioning",
            target=sub.id,
            outcome="Allowed",
            details=f"Plan={req.plan}, Namespace={namespace}",
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A subscription already exists or is currently provisioning for this account.",
        )

    try:
        celery_id = _enqueue_provisioning_task(task.id)
        task.celery_task_id = celery_id
        db.commit()
    except Exception as exc:
        err = f"Failed to enqueue provisioning worker task: {exc}"
        task.status = "FAILED"
        task.sanitized_error = err
        sub.status = "FAILED"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=err,
        )

    return SubscribeResponse(
        subscription_id=sub.id,
        provisioning_task_id=task.id,
        status=sub.status,
        namespace=sub.namespace,
    )


def get_current_subscription_status(db: Session, user: User) -> Optional[SubscriptionStatusResponse]:
    sub = (
        db.query(Subscription)
        .filter(Subscription.user_id == user.id)
        .order_by(Subscription.created_at.desc())
        .first()
    )
    if not sub:
        return None
    latest_task = (
        db.query(ProvisioningTask)
        .filter(ProvisioningTask.subscription_id == sub.id)
        .order_by(ProvisioningTask.created_at.desc())
        .first()
    )
    tools = (
        db.query(ToolInstance)
        .filter(ToolInstance.subscription_id == sub.id)
        .order_by(ToolInstance.tool_type.asc())
        .all()
    )
    return SubscriptionStatusResponse(
        subscription_id=sub.id,
        plan=sub.plan,
        status=sub.status,
        namespace=sub.namespace,
        created_at=sub.created_at,
        activated_at=sub.activated_at,
        latest_task_id=latest_task.id if latest_task else None,
        latest_task_status=latest_task.status if latest_task else None,
        sanitized_error=latest_task.sanitized_error if latest_task else None,
        tools=[
            ToolAvailabilityResponse(
                tool_type=t.tool_type,
                instance_name=t.instance_name,
                status=t.status,
                version=t.version,
                last_health_check=t.last_health_check,
                created_at=t.created_at,
            )
            for t in tools
        ],
    )


def get_provisioning_task_for_user(db: Session, task_id: str, user: User) -> ProvisioningTaskResponse:
    task = db.query(ProvisioningTask).filter(ProvisioningTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Provisioning task not found.")
    sub = db.query(Subscription).filter(Subscription.id == task.subscription_id).first()
    if not sub or (sub.user_id != user.id and user.role != "admin"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to provisioning task.")

    steps = [ProvisioningStepView(**s) for s in (task.steps_json or [])]
    return ProvisioningTaskResponse(
        id=task.id,
        subscription_id=task.subscription_id,
        status=task.status,
        current_step=task.current_step,
        steps=steps,
        sanitized_logs=task.sanitized_logs or "",
        sanitized_error=task.sanitized_error,
        started_at=task.started_at,
        completed_at=task.completed_at,
    )


def retry_provisioning_task(db: Session, task_id: str, user: User) -> ProvisioningTaskResponse:
    task = db.query(ProvisioningTask).filter(ProvisioningTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Provisioning task not found.")
    sub = db.query(Subscription).filter(Subscription.id == task.subscription_id).first()
    if not sub or (sub.user_id != user.id and user.role != "admin"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied.")
    if task.status != "FAILED" and sub.status != "FAILED":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only failed provisioning tasks can be retried.",
        )

    sub.status = "PROVISIONING"
    new_task = ProvisioningTask(
        subscription_id=sub.id,
        status="PENDING",
        current_step="infrastructure_validation",
        steps_json=build_initial_steps(),
        sanitized_logs=f"[{datetime.now(timezone.utc).isoformat()}] Retry initiated by {user.username}.\n",
    )
    db.add(new_task)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Subscription",
            action="Retried failed Ansible provisioning",
            target=sub.id,
            outcome="Allowed",
            details=f"Previous failed task={task.id}",
        )
    )
    db.commit()

    celery_id = _enqueue_provisioning_task(new_task.id)
    new_task.celery_task_id = celery_id
    db.commit()
    return get_provisioning_task_for_user(db, new_task.id, user)
