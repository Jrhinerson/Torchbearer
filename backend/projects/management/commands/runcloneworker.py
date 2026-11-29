import signal

from django.core.management.base import BaseCommand, CommandError

from projects.clone_worker import CloneWorker


class Command(BaseCommand):
    help = "Run the local project clone queue."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true")

    def handle(self, *args, **options):
        try:
            worker = CloneWorker()
            for signum in [signal.SIGINT, signal.SIGTERM]:
                signal.signal(signum, lambda *_: worker.stop.set())
            if hasattr(signal, "SIGBREAK"):
                signal.signal(signal.SIGBREAK, lambda *_: worker.stop.set())
            worker.run(once=options["once"])
        except RuntimeError as error:
            raise CommandError(str(error)) from error
