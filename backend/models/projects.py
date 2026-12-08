from datetime import date, datetime, timezone
from typing import Any, Optional

from core.database import Base
from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column


class Projects(Base):
    __tablename__ = 'projects'
    __table_args__ = {"extend_existing": True}

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True, nullable=False, autoincrement=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    requirement: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stage: Mapped[str] = mapped_column(String, nullable=False)
    messages: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    design: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    design_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    frontend_stack: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    backend_stack: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    code_files: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    demo_html: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    code_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    published: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    slug: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))
