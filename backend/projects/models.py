import uuid

from django.db import models

from .identity import path_key


class ProjectQuerySet(models.QuerySet):
    def active(self):
        return self.filter(removed=False, archived_at__isnull=True)


class Project(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=200)
    path = models.CharField(max_length=4096, unique=True)
    removed = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    pinned_at = models.DateTimeField(null=True, blank=True)
    revision = models.PositiveIntegerField(default=0)
    path_key = models.CharField(max_length=4096, unique=True, editable=False)
    objects = ProjectQuerySet.as_manager()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name", "id"]

    def save(self, *args, **kwargs):
        if not self.path_key:
            self.path_key = path_key(self.path)
        return super().save(*args, **kwargs)

    def __str__(self):
        return self.name
