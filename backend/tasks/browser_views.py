from django.conf import settings
from django.shortcuts import get_object_or_404
from playwright.sync_api import Error
from rest_framework import serializers
from rest_framework.response import Response

from .browser import HOST, MAX_HEIGHT, MAX_WIDTH, MIN_VIEWPORT, PreviewError
from .models import Task
from .views import LocalView


class Address(serializers.Serializer):
    url = serializers.CharField(max_length=2048)


class Coordinates(serializers.Serializer):
    x = serializers.IntegerField(min_value=0, max_value=MAX_WIDTH - 1)
    y = serializers.IntegerField(min_value=0, max_value=MAX_HEIGHT - 1)


class Viewport(serializers.Serializer):
    width = serializers.IntegerField(min_value=MIN_VIEWPORT, max_value=MAX_WIDTH)
    height = serializers.IntegerField(min_value=MIN_VIEWPORT, max_value=MAX_HEIGHT)


class Wheel(Coordinates):
    dx = serializers.IntegerField(min_value=-2000, max_value=2000)
    dy = serializers.IntegerField(min_value=-2000, max_value=2000)


class Key(serializers.Serializer):
    key = serializers.CharField(max_length=80, trim_whitespace=False)


class Text(serializers.Serializer):
    text = serializers.CharField(max_length=4000, trim_whitespace=False)


class AnnotationPick(Coordinates):
    kind = serializers.ChoiceField(choices=("element", "region"))
    version = serializers.IntegerField(min_value=0)
    scroll_x = serializers.IntegerField()
    scroll_y = serializers.IntegerField()
    right = serializers.IntegerField(min_value=1, max_value=MAX_WIDTH, required=False)
    bottom = serializers.IntegerField(min_value=1, max_value=MAX_HEIGHT, required=False)

    def validate(self, data):
        if data["kind"] == "region" and (
            data.get("right", 0) <= data["x"] or data.get("bottom", 0) <= data["y"]
        ):
            raise serializers.ValidationError("Select a region with a width and height.")
        return data


ACTIONS = {
    "resize": Viewport,
    "navigate": Address,
    "back": serializers.Serializer,
    "forward": serializers.Serializer,
    "reload": serializers.Serializer,
    "move": Coordinates,
    "click": Coordinates,
    "wheel": Wheel,
    "key": Key,
    "text": Text,
}


def dispatch_preview(method, *args, status=200):
    if settings.DEMO_MODE:
        return Response({"detail": "The browser is unavailable in the read-only demo."}, status=403)
    try:
        result = HOST.call(method, *args)
    except PreviewError as error:
        return Response({"detail": str(error)}, status=error.status)
    except ValueError as error:
        return Response({"detail": str(error)}, status=400)
    except Error:
        return Response(
            {"detail": "Chromium could not complete the request. Try again."}, status=422
        )
    return Response(result, status=status, headers={"Cache-Control": "no-store"})


class BrowserOpenView(LocalView):
    def post(self, request, pk):
        get_object_or_404(Task.objects.only("id"), pk=pk)
        data = Address(data=request.data)
        data.is_valid(raise_exception=True)
        return dispatch_preview(HOST.open, str(pk), data.validated_data["url"], status=201)


class BrowserSessionView(LocalView):
    def get(self, request, pk, session):
        return dispatch_preview(HOST.frame, str(pk), session)

    def post(self, request, pk, session):
        action = request.data.get("action") if isinstance(request.data, dict) else None
        if not isinstance(action, str) or action not in ACTIONS:
            return Response({"detail": "Unknown browser action."}, status=400)
        data = ACTIONS[action](data=request.data)
        data.is_valid(raise_exception=True)
        return dispatch_preview(
            HOST.action, str(pk), session, action, data.validated_data, status=204
        )

    def delete(self, request, pk, session):
        return dispatch_preview(HOST.close, str(pk), session, status=204)


class BrowserPickView(LocalView):
    def post(self, request, pk, session):
        data = AnnotationPick(data=request.data)
        data.is_valid(raise_exception=True)
        return dispatch_preview(HOST.pick, str(pk), session, data.validated_data)
