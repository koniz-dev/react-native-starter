import java.lang.reflect.Constructor;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import maestro.cli.model.FlowStatus;
import maestro.cli.model.TestExecutionSummary;
import maestro.cli.report.JUnitTestSuiteReporter;
import okio.Buffer;

/** Regenerates XML with the installed, pinned CLI's actual JUnit serializer. */
public class GenerateMaestroReports {
  public static void main(String[] args) throws Exception {
    write("maestro-2.11.0-incomplete.xml", List.of(
        FlowStatus.SUCCESS, FlowStatus.PENDING, FlowStatus.CANCELED, FlowStatus.STOPPED));
    write("maestro-2.11.0-all-statuses.xml", Arrays.asList(FlowStatus.values()));
  }

  private static void write(String file, List<FlowStatus> statuses) throws Exception {
    // Kotlin's nullable Duration gives these models private primary constructors.
    Constructor<?> flowConstructor = Arrays.stream(TestExecutionSummary.FlowResult.class.getDeclaredConstructors())
        .filter(c -> c.getParameterCount() == 12).findFirst().orElseThrow();
    flowConstructor.setAccessible(true);
    var flows = new ArrayList<TestExecutionSummary.FlowResult>();
    int passed = 0;
    for (var status : statuses) {
      if (status == FlowStatus.SUCCESS || status == FlowStatus.WARNING) passed++;
      var failure = status == FlowStatus.ERROR ? new TestExecutionSummary.Failure("fixture failure") : null;
      flows.add((TestExecutionSummary.FlowResult) flowConstructor.newInstance(
          status.name(), status.name() + ".yaml", status, failure, null, null,
          Map.of(), List.of(), List.of(), status.name() + ".yaml", null, null));
    }
    Constructor<?> suiteConstructor = Arrays.stream(TestExecutionSummary.SuiteResult.class.getDeclaredConstructors())
        .filter(c -> c.getParameterCount() == 8).findFirst().orElseThrow();
    suiteConstructor.setAccessible(true);
    var suite = (TestExecutionSummary.SuiteResult) suiteConstructor.newInstance(
        false, flows, null, null, "probe", null, null, null);
    var summary = new TestExecutionSummary(false, List.of(suite), passed, flows.size());
    var buffer = new Buffer();
    JUnitTestSuiteReporter.Companion.xml("probe", ZoneId.of("UTC")).report(summary, buffer);
    Files.writeString(Path.of("testing/fixtures/e2e", file), buffer.readUtf8());
  }
}
